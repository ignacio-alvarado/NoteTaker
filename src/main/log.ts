import { appendFileSync, mkdirSync, renameSync, statSync } from 'fs'
import { homedir } from 'os'
import { basename, extname, join } from 'path'

/**
 * Log de diagnóstico en `userData/logs/main.log`: en la app empaquetada (sobre todo en Windows)
 * la consola no se ve, y sin esto no hay forma de saber dónde falló algo en el equipo del usuario.
 *
 * Solo datos técnicos: nunca tokens, claves, títulos ni texto de transcripciones. Cada línea pasa
 * por `redact()`, que cambia la carpeta del usuario por `~` y las rutas protegidas (los archivos
 * que transcribe el usuario) por `<input.ext>`.
 */

type Level = 'INFO' | 'WARN' | 'ERROR'

const DEFAULT_MAX_BYTES = 1024 * 1024
let file: string | null = null
let maxBytes = DEFAULT_MAX_BYTES

/** Rutas protegidas → número de usos (varios trabajos pueden usar el mismo archivo). */
const protectedPaths = new Map<string, number>()

export function initLog(dir: string, opts: { maxBytes?: number } = {}): void {
  maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES
  try {
    mkdirSync(dir, { recursive: true })
    file = join(dir, 'main.log')
  } catch {
    file = null
  }
}

export function logsDir(userData: string): string {
  return join(userData, 'logs')
}

export interface RedactContext {
  home: string
  paths: Iterable<string>
  /** Windows: las rutas no distinguen mayúsculas. */
  caseInsensitive: boolean
}

function safeHome(): string {
  try {
    return homedir()
  } catch {
    return ''
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Patrón que acepta `/` y `\` como separador, porque en Windows aparecen las dos. */
function pathPattern(path: string, flags: string): RegExp {
  const source = path
    .split(/[\\/]+/)
    .map(escapeRegExp)
    .join('[\\\\/]+')
  return new RegExp(source, flags)
}

function defaultContext(): RedactContext {
  return {
    home: safeHome(),
    paths: protectedPaths.keys(),
    caseInsensitive: process.platform === 'win32'
  }
}

/** Quita del texto las rutas protegidas (y su nombre de archivo) y la carpeta del usuario. */
export function redact(text: string, ctx: RedactContext = defaultContext()): string {
  const flags = ctx.caseInsensitive ? 'gi' : 'g'
  let out = text
  // Las más largas primero, para no dejar trozos de una ruta que contiene a otra.
  const paths = [...ctx.paths].filter(Boolean).sort((a, b) => b.length - a.length)
  for (const path of paths) {
    const placeholder = `<input${extname(path)}>`
    out = out.replace(pathPattern(path, flags), placeholder)
    const name = basename(path)
    if (name.length > 3) out = out.replace(new RegExp(escapeRegExp(name), flags), placeholder)
  }
  if (ctx.home && ctx.home.length > 1) out = out.replace(pathPattern(ctx.home, flags), '~')
  return out
}

/**
 * Marca una ruta del usuario (p. ej. el archivo que se transcribe) para que nunca aparezca en el
 * log. Devuelve la función que la retira.
 */
export function protectPath(path: string): () => void {
  protectedPaths.set(path, (protectedPaths.get(path) ?? 0) + 1)
  let done = false
  return () => {
    if (done) return
    done = true
    const n = (protectedPaths.get(path) ?? 1) - 1
    if (n <= 0) protectedPaths.delete(path)
    else protectedPaths.set(path, n)
  }
}

function write(level: Level, scope: string, message: string): void {
  if (!file) return
  // Una entrada por línea: los saltos (salida de ffmpeg, stacks) se unen con « | ».
  const body = redact(message)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .join(' | ')
  const line = `${new Date().toISOString()} ${level} [${scope}] ${body}\n`
  try {
    // Rotación simple: se conserva el log anterior como main.old.log.
    try {
      if (statSync(file).size > maxBytes) renameSync(file, `${file.replace(/\.log$/, '')}.old.log`)
    } catch {
      // Aún no existe.
    }
    appendFileSync(file, line, 'utf8')
  } catch {
    // El log nunca debe romper la app.
  }
}

export function describeError(err: unknown, opts: { stack?: boolean } = {}): string {
  if (!(err instanceof Error)) return String(err)
  const code = (err as Error & { code?: string }).code
  const cause = (err as Error & { cause?: unknown }).cause
  const causeText =
    cause instanceof Error
      ? ` (cause: ${(cause as Error & { code?: string }).code ?? ''} ${cause.message})`
      : ''
  const head = `${code && !err.message.includes(code) ? `${code} ` : ''}${err.message}${causeText}`
  return opts.stack && err.stack ? `${head}\n${err.stack.split('\n').slice(1).join('\n')}` : head
}

export const log = {
  info: (scope: string, message: string): void => write('INFO', scope, message),
  warn: (scope: string, message: string, err?: unknown): void =>
    write('WARN', scope, err === undefined ? message : `${message}: ${describeError(err)}`),
  error: (scope: string, message: string, err?: unknown, opts: { stack?: boolean } = {}): void =>
    write('ERROR', scope, err === undefined ? message : `${message}: ${describeError(err, opts)}`),
  /** Cabecera al arrancar: versión, sistema… para saber de qué equipo viene el log. */
  session: (fields: Record<string, string | number | boolean>): void =>
    write(
      'INFO',
      'app',
      `---- session start: ${Object.entries(fields)
        .map(([k, v]) => `${k}=${v}`)
        .join(' ')}`
    )
}
