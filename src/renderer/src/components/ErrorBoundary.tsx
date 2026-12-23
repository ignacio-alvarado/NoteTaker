import { Component, type ErrorInfo, type ReactNode } from 'react'
import i18n from '../i18n'
import { logError } from '../lib/log'

interface State {
  failed: boolean
}

/**
 * Si un componente falla al renderizar, React desmonta toda la app y queda la ventana en blanco.
 * Aquí se registra el error y se muestra un aviso con la forma de salir de ahí.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { failed: false }

  static getDerivedStateFromError(): State {
    return { failed: true }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const stack = info.componentStack?.trim().split('\n').slice(0, 8).join('\n')
    logError('react', `render failed${stack ? ` in\n${stack}` : ''}`, error)
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
        <h1 className="text-lg font-semibold">{i18n.t('crash.title')}</h1>
        <p className="max-w-md text-sm text-zinc-600 dark:text-zinc-400">{i18n.t('crash.body')}</p>
        <div className="flex gap-2">
          <button className="btn-primary" onClick={() => window.location.reload()}>
            {i18n.t('crash.reload')}
          </button>
          <button className="btn-secondary" onClick={() => void window.api.openLogsFolder()}>
            {i18n.t('settings.general.openLogs')}
          </button>
        </div>
      </div>
    )
  }
}
