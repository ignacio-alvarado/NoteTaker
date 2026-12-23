export type RendererLogLevel = 'info' | 'warn' | 'error'

const LEVELS = new Set<RendererLogLevel>(['info', 'warn', 'error'])
const MAX_MESSAGE = 2000
const MAX_SCOPE = 40

export interface RendererLogSinkOptions {
  write: (level: RendererLogLevel, scope: string, message: string) => void
  /** Líneas aceptadas por ventana; el resto se descarta (un bucle de errores no llena el disco). */
  maxPerWindow?: number
  windowMs?: number
  now?: () => number
}

/**
 * Recibe las líneas que manda la interfaz por IPC: valida lo que llega (viene del renderer, así
 * que no se da por bueno), recorta y limita cuántas se escriben por minuto.
 */
export function createRendererLogSink(
  opts: RendererLogSinkOptions
): (level: unknown, scope: unknown, message: unknown) => void {
  const max = opts.maxPerWindow ?? 50
  const windowMs = opts.windowMs ?? 60_000
  const now = opts.now ?? Date.now
  let windowStart = now()
  let count = 0
  let dropped = 0

  return (level, scope, message) => {
    if (typeof level !== 'string' || !LEVELS.has(level as RendererLogLevel)) return
    if (typeof scope !== 'string' || typeof message !== 'string') return

    const t = now()
    if (t - windowStart >= windowMs) {
      if (dropped) opts.write('warn', 'renderer', `${dropped} log lines dropped (rate limit)`)
      windowStart = t
      count = 0
      dropped = 0
    }
    if (count >= max) {
      dropped++
      return
    }
    count++
    const cleanScope = scope.replace(/[^\w.-]/g, '').slice(0, MAX_SCOPE) || 'ui'
    const cleanMessage =
      message.length > MAX_MESSAGE ? `${message.slice(0, MAX_MESSAGE)}… (truncated)` : message
    opts.write(level as RendererLogLevel, `renderer/${cleanScope}`, cleanMessage)
  }
}
