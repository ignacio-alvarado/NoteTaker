import { appendFileSync, mkdirSync, renameSync, statSync } from 'fs'
import { join } from 'path'

/**
 * Log de diagnóstico en `userData/logs/main.log`: en la app empaquetada (sobre todo en Windows)
 * la consola no se ve, y sin esto no hay forma de saber dónde falló algo en el equipo del usuario.
 * Nunca se escriben tokens ni claves.
 */

const MAX_BYTES = 1024 * 1024
let file: string | null = null

export function initLog(dir: string): void {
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

function write(level: 'INFO' | 'ERROR', scope: string, message: string): void {
  if (!file) return
  const line = `${new Date().toISOString()} ${level} [${scope}] ${message}\n`
  try {
    // Rotación simple: se conserva el log anterior como main.old.log.
    try {
      if (statSync(file).size > MAX_BYTES) renameSync(file, `${file.replace(/\.log$/, '')}.old.log`)
    } catch {
      // Aún no existe.
    }
    appendFileSync(file, line, 'utf8')
  } catch {
    // El log nunca debe romper la app.
  }
}

export function describeError(err: unknown): string {
  if (!(err instanceof Error)) return String(err)
  const cause = (err as Error & { cause?: unknown }).cause
  const causeText =
    cause instanceof Error
      ? ` (cause: ${(cause as Error & { code?: string }).code ?? ''} ${cause.message})`
      : ''
  return `${err.message}${causeText}`
}

export const log = {
  info: (scope: string, message: string): void => write('INFO', scope, message),
  error: (scope: string, message: string, err?: unknown): void =>
    write('ERROR', scope, err === undefined ? message : `${message}: ${describeError(err)}`)
}
