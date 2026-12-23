import {
  createHash,
  createPublicKey,
  randomBytes,
  randomUUID,
  verify,
  type JsonWebKey
} from 'crypto'
import { readFileSync } from 'fs'
import { rename, writeFile } from 'fs/promises'
import { createServer, type Server, type ServerResponse } from 'http'
import type { AddressInfo } from 'net'
import { join } from 'path'
import { AppErrorException } from '@shared/errors'
import type { ChatGPTAccountInfo, UiLanguage } from '@shared/types'
import { describeError, log } from '../log'

/**
 * «Sign in with ChatGPT» con uso del plan (scope `chatgpt.tokens.use.direct`): OAuth 2.0 con
 * PKCE y callback en loopback, registro dinámico del cliente y refresco con rotación.
 * Ver https://developers.openai.com/siwc/token-sharing-open-source
 */

export const CHATGPT_SCOPE = 'chatgpt.tokens.use.direct'
const SCOPES = `openid profile email offline_access resource.invoke ${CHATGPT_SCOPE}`
const DYNAMIC_CLIENT = 'dynamic_agent_client'
const AGENT_NAME = 'NoteTaker'
/** El path es fijo desde el primer registro; solo puede cambiar el puerto. */
const CALLBACK_PATH = '/auth/callback'
/** Margen para iniciar sesión en el navegador (incluida la verificación en dos pasos). */
const SIGN_IN_TIMEOUT_MS = 10 * 60_000
/** Límite de cada petición a OpenAI durante el inicio de sesión. */
const HTTP_TIMEOUT_MS = 30_000
/** Tolerancia con el reloj del equipo al validar el ID token. */
const CLOCK_TOLERANCE_MS = 5 * 60_000
/** Se refresca el access token si caduca en menos de esto. */
const REFRESH_MARGIN_MS = 2 * 60_000
/** Errores de refresco que invalidan la sesión: hay que volver a conectar. */
const DEAD_REFRESH = new Set([
  'invalid_grant',
  'invalid_refresh_token',
  'token_expired',
  'refresh_token_expired',
  'refresh_token_invalidated',
  'refresh_token_reused'
])

export interface ChatGPTEndpoints {
  /** Emisor OIDC; también es la base de authorize/token. */
  issuer: string
  /** Base de la Responses API y del listado de modelos. */
  apiBase: string
}

export const DEFAULT_CHATGPT_ENDPOINTS: ChatGPTEndpoints = {
  issuer: 'https://auth.openai.com',
  apiBase: 'https://api.openai.com/v1'
}

/** Cifrado de secretos en reposo (safeStorage en la app; inyectable en los tests). */
export interface SecretBox {
  available(): boolean
  encrypt(plain: string): string
  decrypt(stored: string): string
}

export interface ChatGPTAccountDeps {
  dir: string
  secrets: SecretBox
  openBrowser: (url: string) => Promise<void>
  endpoints?: ChatGPTEndpoints
  onChange?: () => void
  /** `fetch` para hablar con OpenAI; en la app, el de Chromium (proxy y certificados del sistema). */
  fetch?: typeof fetch
  /** Idioma de la página que ve el usuario en el navegador al volver del inicio de sesión. */
  language?: () => UiLanguage
}

interface Session {
  email: string | null
  subject: string
  idToken: string
  accessToken: string
  refreshToken: string
  /** Epoch ms. */
  expiresAt: number
  scopes: string[]
}

interface StoredAuth {
  /** Cliente emitido por OpenAI en el primer registro; no es secreto. */
  clientId?: string
  /** `Session` cifrada. */
  session?: string
}

interface TokenResponse {
  access_token: string
  refresh_token?: string
  id_token?: string
  expires_in?: number
  scope?: string
}

interface Discovery {
  issuer: string
  jwks_uri: string
  revocation_endpoint?: string
}

export interface ChatGPTModel {
  slug: string
  displayName: string
}

export function base64url(buf: Buffer): string {
  return buf.toString('base64url')
}

/** Reto PKCE S256: base64url(SHA-256(verifier)) sin relleno. */
export function pkceChallenge(verifier: string): string {
  return base64url(createHash('sha256').update(verifier).digest())
}

export interface AuthorizeParams {
  clientId: string | null
  hostId: string
  redirectUri: string
  state: string
  nonce: string
  challenge: string
  idTokenHint?: string
}

export function buildAuthorizeUrl(issuer: string, p: AuthorizeParams): string {
  const url = new URL('/api/accounts/authorize', issuer)
  const q = url.searchParams
  q.set('client_id', p.clientId ?? DYNAMIC_CLIENT)
  // El nombre solo se indica al registrarse por primera vez.
  if (!p.clientId) q.set('agent_name_hint', AGENT_NAME)
  q.set('ext_agent_host_id', p.hostId)
  q.set('response_type', 'code')
  q.set('redirect_uri', p.redirectUri)
  q.set('scope', SCOPES)
  q.set('resource', 'https://api.openai.com/v1')
  q.set('state', p.state)
  q.set('nonce', p.nonce)
  q.set('code_challenge_method', 'S256')
  q.set('code_challenge', p.challenge)
  if (p.idTokenHint) q.set('id_token_hint', p.idTokenHint)
  return url.toString()
}

function decodeJwtPart<T>(part: string): T {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as T
}

interface IdClaims {
  iss: string
  aud: string | string[]
  sub: string
  exp: number
  iat?: number
  nonce?: string
  email?: string
}

async function readJson<T>(res: Response): Promise<T> {
  const text = await res.text()
  try {
    return JSON.parse(text) as T
  } catch {
    throw new AppErrorException('SIGN_IN_FAILED', `${res.status} ${text.slice(0, 200)}`)
  }
}

type CallbackOutcome = 'ok' | 'failed' | 'stale'

const CALLBACK_MESSAGES: Record<UiLanguage, Record<CallbackOutcome, string>> = {
  es: {
    ok: 'NoteTaker ya está conectado con ChatGPT. Puedes cerrar esta pestaña.',
    failed:
      'No se pudo conectar NoteTaker con ChatGPT. Vuelve a la app para ver el motivo e intentarlo de nuevo.',
    stale: 'Este inicio de sesión ya se procesó. Vuelve a NoteTaker.'
  },
  en: {
    ok: 'NoteTaker is now connected to ChatGPT. You can close this tab.',
    failed: 'NoteTaker could not connect to ChatGPT. Go back to the app to see why and try again.',
    stale: 'This sign-in was already processed. Go back to NoteTaker.'
  }
}

export function callbackPage(lang: UiLanguage, outcome: CallbackOutcome): string {
  const msg = CALLBACK_MESSAGES[lang][outcome]
  return `<!doctype html><html lang="${lang}"><meta charset="utf-8"><title>NoteTaker</title><body style="font:16px system-ui;padding:3rem;text-align:center">${msg}</body></html>`
}

/**
 * Servidor de un solo uso en 127.0.0.1 que espera la redirección de OpenAI. La respuesta al
 * navegador queda abierta hasta que la app termina (canje, validación y guardado): así la página
 * solo dice «conectado» cuando de verdad lo está.
 */
async function startLoopback(
  signal: AbortSignal,
  lang: () => UiLanguage
): Promise<{
  redirectUri: string
  callback: Promise<URLSearchParams>
  respond: (ok: boolean) => Promise<void>
  close: () => void
}> {
  let resolveCb!: (p: URLSearchParams) => void
  let rejectCb!: (e: unknown) => void
  const callback = new Promise<URLSearchParams>((res, rej) => {
    resolveCb = res
    rejectCb = rej
  })
  // Evita un "unhandled rejection" si se cierra antes de que alguien espere.
  callback.catch(() => undefined)

  let received = false
  let pendingRes: ServerResponse | null = null
  const send = (res: ServerResponse, outcome: CallbackOutcome): Promise<void> =>
    new Promise((resolve) => {
      res.once('finish', resolve)
      res.once('close', resolve)
      res
        .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
        .end(callbackPage(lang(), outcome))
    })

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (url.pathname !== CALLBACK_PATH) {
      res.writeHead(404).end()
      return
    }
    // Recargas o pestañas repetidas: solo cuenta la primera redirección.
    if (received) {
      void send(res, 'stale')
      return
    }
    received = true
    pendingRes = res
    resolveCb(url.searchParams)
  })
  await new Promise<void>((res, rej) => {
    server.once('error', rej)
    server.listen(0, '127.0.0.1', res)
  })
  const { port } = server.address() as AddressInfo

  const timer = setTimeout(
    () => rejectCb(new AppErrorException('SIGN_IN_FAILED', 'timeout')),
    SIGN_IN_TIMEOUT_MS
  )
  const onAbort = (): void => rejectCb(new AppErrorException('CANCELLED'))
  signal.addEventListener('abort', onAbort)

  const respond = async (ok: boolean): Promise<void> => {
    const res = pendingRes
    pendingRes = null
    if (res) await send(res, ok ? 'ok' : 'failed')
  }

  return {
    redirectUri: `http://127.0.0.1:${port}${CALLBACK_PATH}`,
    callback,
    respond,
    close: () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      void respond(false)
      server.close()
      server.closeIdleConnections()
      // Deja salir la página pendiente antes de cortar lo que quede abierto.
      setTimeout(() => server.closeAllConnections(), 2000).unref()
    }
  }
}

/**
 * Cuenta de ChatGPT conectada a NoteTaker. Los tokens viven cifrados en
 * `chatgpt-auth.json` y solo se usan en el proceso main.
 */
export class ChatGPTAccount {
  private readonly hostPath: string
  private readonly authPath: string
  private readonly endpoints: ChatGPTEndpoints
  private readonly fetch: typeof fetch
  private hostId: string | null = null
  private stored: StoredAuth
  private session: Session | null = null
  private refreshing: Promise<Session> | null = null
  private pending: AbortController | null = null
  private discovery: Promise<Discovery> | null = null

  constructor(private readonly deps: ChatGPTAccountDeps) {
    this.hostPath = join(deps.dir, 'chatgpt-host.json')
    this.authPath = join(deps.dir, 'chatgpt-auth.json')
    this.endpoints = deps.endpoints ?? DEFAULT_CHATGPT_ENDPOINTS
    this.fetch = deps.fetch ?? ((input, init) => globalThis.fetch(input, init))
    this.stored = readJsonSync<StoredAuth>(this.authPath) ?? {}
    if (this.stored.session) {
      try {
        this.session = JSON.parse(deps.secrets.decrypt(this.stored.session)) as Session
      } catch {
        this.session = null
      }
    }
  }

  info(): ChatGPTAccountInfo | null {
    return this.session ? { email: this.session.email } : null
  }

  /** Abre el navegador para conectar la cuenta y espera la redirección. */
  async signIn(): Promise<ChatGPTAccountInfo> {
    if (!this.deps.secrets.available()) throw new AppErrorException('ENCRYPTION_UNAVAILABLE')
    this.pending?.abort()
    const controller = new AbortController()
    this.pending = controller
    log.info('chatgpt', 'sign-in started')

    const verifier = base64url(randomBytes(32))
    const state = base64url(randomBytes(16))
    const nonce = base64url(randomBytes(16))
    const loopback = await startLoopback(controller.signal, this.deps.language ?? (() => 'es'))
    try {
      const authorizeUrl = buildAuthorizeUrl(this.endpoints.issuer, {
        clientId: this.stored.clientId ?? null,
        hostId: await this.getHostId(),
        redirectUri: loopback.redirectUri,
        state,
        nonce,
        challenge: pkceChallenge(verifier),
        idTokenHint: this.session?.idToken
      })
      await this.deps.openBrowser(authorizeUrl)
      log.info('chatgpt', `browser opened, waiting on ${loopback.redirectUri}`)
      const params = await loopback.callback
      log.info(
        'chatgpt',
        `callback received (code: ${params.has('code')}, client_id: ${params.has('client_id')}, error: ${params.get('error') ?? 'none'})`
      )

      try {
        const info = await this.completeSignIn(params, {
          state,
          nonce,
          verifier,
          redirectUri: loopback.redirectUri
        })
        await loopback.respond(true)
        log.info('chatgpt', 'sign-in completed')
        return info
      } catch (err) {
        await loopback.respond(false)
        throw err
      }
    } catch (err) {
      log.error('chatgpt', 'sign-in failed', err)
      throw err
    } finally {
      loopback.close()
      if (this.pending === controller) this.pending = null
    }
  }

  /** Valida el callback, canjea el código, verifica el ID token y guarda la sesión. */
  private async completeSignIn(
    params: URLSearchParams,
    flow: { state: string; nonce: string; verifier: string; redirectUri: string }
  ): Promise<ChatGPTAccountInfo> {
    if (params.get('state') !== flow.state) throw new AppErrorException('SIGN_IN_FAILED', 'state')
    const error = params.get('error')
    if (error) {
      throw new AppErrorException(
        error === 'access_denied' ? 'ACCOUNT_NOT_ELIGIBLE' : 'SIGN_IN_FAILED',
        params.get('error_description') ?? error
      )
    }
    const code = params.get('code')
    // En una reautorización el callback puede omitir el client_id: se conserva el guardado.
    const clientId = params.get('client_id') ?? this.stored.clientId
    if (!code || !clientId || clientId === DYNAMIC_CLIENT)
      throw new AppErrorException('SIGN_IN_FAILED', 'missing code or client_id')
    this.stored.clientId = clientId

    const tokens = await this.tokenRequest({
      grant_type: 'authorization_code',
      code,
      client_id: clientId,
      redirect_uri: flow.redirectUri,
      code_verifier: flow.verifier
    })
    log.info('chatgpt', 'code exchanged')
    const scopes = (tokens.scope ?? params.get('scope') ?? '').split(/\s+/).filter(Boolean)
    if (!scopes.includes(CHATGPT_SCOPE)) throw new AppErrorException('ACCOUNT_NOT_ELIGIBLE')
    if (!tokens.id_token || !tokens.refresh_token)
      throw new AppErrorException('SIGN_IN_FAILED', 'incomplete token response')

    const claims = await this.verifyIdToken(tokens.id_token, clientId, flow.nonce)
    log.info('chatgpt', 'id_token verified')
    await this.saveSession({
      email: claims.email ?? null,
      subject: claims.sub,
      idToken: tokens.id_token,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token,
      expiresAt: Date.now() + (tokens.expires_in ?? 3600) * 1000,
      scopes
    })
    log.info('chatgpt', 'session saved')
    return this.info()!
  }

  cancelSignIn(): void {
    this.pending?.abort()
  }

  /** Revoca el refresh token (si se puede) y borra la sesión local. */
  async signOut(): Promise<void> {
    const session = this.session
    const clientId = this.stored.clientId
    await this.clearSession()
    if (!session || !clientId) return
    try {
      const { revocation_endpoint } = await this.getDiscovery()
      if (!revocation_endpoint) return
      await this.request(revocation_endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          token: session.refreshToken,
          token_type_hint: 'refresh_token',
          client_id: clientId
        }).toString()
      })
    } catch {
      // La sesión local ya está borrada; si la revocación falla, el token caduca solo.
    }
  }

  /** Access token vigente; refresca (una sola vez aunque haya llamadas simultáneas) si hace falta. */
  async getAccessToken(): Promise<string> {
    const session = this.session
    if (!session) throw new AppErrorException('ACCOUNT_SIGNED_OUT')
    if (session.expiresAt - Date.now() > REFRESH_MARGIN_MS) return session.accessToken
    this.refreshing ??= this.refresh(session).finally(() => (this.refreshing = null))
    return (await this.refreshing).accessToken
  }

  async listModels(): Promise<ChatGPTModel[]> {
    const token = await this.getAccessToken()
    const res = await this.request(`${this.endpoints.apiBase}/models`, {
      headers: { Authorization: `Bearer ${token}` }
    })
    if (res.status === 401) throw new AppErrorException('ACCOUNT_SIGNED_OUT')
    if (!res.ok) throw new AppErrorException('API_ERROR', `${res.status} ${await res.text()}`)
    const body = (await res.json()) as {
      models?: Array<{ slug: string; display_name?: string; visibility?: string }>
    }
    return (body.models ?? [])
      .filter((m) => m.visibility === undefined || m.visibility === 'list')
      .map((m) => ({ slug: m.slug, displayName: m.display_name ?? m.slug }))
  }

  private async refresh(session: Session): Promise<Session> {
    const clientId = this.stored.clientId
    if (!clientId) throw new AppErrorException('ACCOUNT_SIGNED_OUT')
    let tokens: TokenResponse
    try {
      tokens = await this.tokenRequest({
        grant_type: 'refresh_token',
        refresh_token: session.refreshToken,
        client_id: clientId
      })
    } catch (err) {
      if (err instanceof AppErrorException && err.code === 'ACCOUNT_SIGNED_OUT') {
        log.error('chatgpt', 'refresh token rejected, signing out', err)
        await this.clearSession()
      }
      throw err
    }
    const next: Session = {
      ...session,
      accessToken: tokens.access_token,
      // Rotación: solo vale el último refresh token emitido.
      refreshToken: tokens.refresh_token ?? session.refreshToken,
      idToken: tokens.id_token ?? session.idToken,
      expiresAt: Date.now() + (tokens.expires_in ?? 3600) * 1000,
      scopes: tokens.scope ? tokens.scope.split(/\s+/).filter(Boolean) : session.scopes
    }
    await this.saveSession(next)
    return next
  }

  /** Petición a OpenAI con límite de tiempo; los fallos de red llevan el motivo real. */
  private async request(url: string | URL, init: RequestInit = {}): Promise<Response> {
    try {
      return await this.fetch(url.toString(), {
        ...init,
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS)
      })
    } catch (err) {
      const detail =
        err instanceof Error && err.name === 'TimeoutError'
          ? `timeout ${new URL(url).host}`
          : `${new URL(url).host}: ${describeError(err)}`
      throw new AppErrorException('NETWORK', detail)
    }
  }

  private async tokenRequest(params: Record<string, string>): Promise<TokenResponse> {
    const res = await this.request(new URL('/api/accounts/oauth/token', this.endpoints.issuer), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ...params, resource: 'https://api.openai.com/v1' }).toString()
    })
    const body = await readJson<TokenResponse & { error?: string; error_description?: string }>(res)
    if (!res.ok || body.error) {
      const code = body.error ?? String(res.status)
      if (params.grant_type === 'refresh_token' && DEAD_REFRESH.has(code))
        throw new AppErrorException('ACCOUNT_SIGNED_OUT', code)
      throw new AppErrorException('SIGN_IN_FAILED', body.error_description ?? code)
    }
    return body
  }

  /** Firma (JWKS del emisor), `iss`, `aud`, `exp` y `nonce` del ID token. */
  private async verifyIdToken(token: string, clientId: string, nonce: string): Promise<IdClaims> {
    const [h, p, s] = token.split('.')
    if (!h || !p || !s) throw new AppErrorException('SIGN_IN_FAILED', 'id_token')
    const header = decodeJwtPart<{ alg: string; kid?: string }>(h)
    const claims = decodeJwtPart<IdClaims>(p)

    const discovery = await this.getDiscovery()
    const jwks = await readJson<{ keys: Array<JsonWebKey & { kid?: string }> }>(
      await this.request(discovery.jwks_uri)
    )
    const jwk = jwks.keys.find((k) => !header.kid || k.kid === header.kid)
    if (!jwk) throw new AppErrorException('SIGN_IN_FAILED', 'id_token key')
    const key = createPublicKey({ key: jwk, format: 'jwk' })
    const data = Buffer.from(`${h}.${p}`)
    const sig = Buffer.from(s, 'base64url')
    const valid =
      header.alg === 'RS256'
        ? verify('RSA-SHA256', data, key, sig)
        : header.alg === 'ES256'
          ? verify('SHA256', data, { key, dsaEncoding: 'ieee-p1363' }, sig)
          : false

    const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
    const issuer = discovery.issuer.replace(/\/$/, '')
    if (
      !valid ||
      claims.iss.replace(/\/$/, '') !== issuer ||
      !aud.includes(clientId) ||
      claims.nonce !== nonce
    ) {
      throw new AppErrorException('SIGN_IN_FAILED', 'id_token')
    }
    // Token auténtico: si su hora no cuadra con la del equipo, el problema es el reloj local.
    const now = Date.now()
    const skew = claims.iat ? now - claims.iat * 1000 : 0
    if (Math.abs(skew) > CLOCK_TOLERANCE_MS || claims.exp * 1000 + CLOCK_TOLERANCE_MS < now) {
      const minutes = Math.round((skew || now - claims.exp * 1000) / 60_000)
      throw new AppErrorException('CLOCK_SKEW', `${minutes > 0 ? '+' : ''}${minutes} min`)
    }
    return claims
  }

  private getDiscovery(): Promise<Discovery> {
    this.discovery ??= this.request(
      new URL('/.well-known/openid-configuration', this.endpoints.issuer)
    ).then((res) => readJson<Discovery>(res))
    // Si falla, no se cachea el error.
    this.discovery.catch(() => (this.discovery = null))
    return this.discovery
  }

  private async getHostId(): Promise<string> {
    if (this.hostId) return this.hostId
    const saved = readJsonSync<{ hostId?: string }>(this.hostPath)?.hostId
    this.hostId = saved ?? `urn:uuid:${randomUUID()}`
    if (!saved) await writeJsonAtomic(this.hostPath, { hostId: this.hostId })
    return this.hostId
  }

  private async saveSession(session: Session): Promise<void> {
    this.session = session
    this.stored.session = this.deps.secrets.encrypt(JSON.stringify(session))
    await writeJsonAtomic(this.authPath, this.stored)
    this.deps.onChange?.()
  }

  private async clearSession(): Promise<void> {
    const had = this.session !== null
    this.session = null
    delete this.stored.session
    await writeJsonAtomic(this.authPath, this.stored)
    if (had) this.deps.onChange?.()
  }
}

function readJsonSync<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return null
  }
}

/** Errores de Windows cuando otro proceso (antivirus, indexador, copia de seguridad) tiene el archivo abierto. */
const RETRYABLE_FS = new Set(['EPERM', 'EBUSY', 'EACCES'])

/** `rename` con reintentos: en Windows reemplazar un archivo abierto por otro proceso falla un momento. */
export async function renameWithRetry(
  from: string,
  to: string,
  doRename: (from: string, to: string) => Promise<void> = rename,
  delays = [50, 100, 200, 400, 800]
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await doRename(from, to)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (attempt >= delays.length || !code || !RETRYABLE_FS.has(code)) throw err
      await new Promise((r) => setTimeout(r, delays[attempt]))
    }
  }
}

async function writeJsonAtomic(path: string, data: unknown): Promise<void> {
  const tmp = `${path}.tmp`
  await writeFile(tmp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 })
  try {
    await renameWithRetry(tmp, path)
  } catch (err) {
    log.error('chatgpt', `could not write ${path}`, err)
    throw err
  }
}
