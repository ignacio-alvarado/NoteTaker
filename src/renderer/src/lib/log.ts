/** Envía una línea al log de diagnóstico del proceso main. Nunca lanza: el log no debe romper nada. */
export function logLine(level: 'info' | 'warn' | 'error', scope: string, message: string): void {
  try {
    window.api?.logRenderer(level, scope, message)
  } catch {
    // Sin preload (p. ej. en pruebas): no hay dónde escribir.
  }
}

export function describeError(err: unknown): string {
  if (err instanceof Error) {
    const stack = err.stack?.split('\n').slice(1, 8).join('\n')
    return `${err.name}: ${err.message}${stack ? `\n${stack}` : ''}`
  }
  try {
    return typeof err === 'string' ? err : JSON.stringify(err)
  } catch {
    return String(err)
  }
}

export function logError(scope: string, message: string, err?: unknown): void {
  logLine('error', scope, err === undefined ? message : `${message}: ${describeError(err)}`)
}

/** Errores sin capturar y promesas rechazadas sin `catch` en la interfaz. */
export function installGlobalErrorLogging(): void {
  window.addEventListener('error', (e) => {
    logError(
      'window',
      `uncaught error at ${e.filename?.split('/').pop() ?? '?'}:${e.lineno}:${e.colno}`,
      e.error ?? e.message
    )
  })
  window.addEventListener('unhandledrejection', (e) => {
    logError('window', 'unhandled rejection', e.reason)
  })
}
