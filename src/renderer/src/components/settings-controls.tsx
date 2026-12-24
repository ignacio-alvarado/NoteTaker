import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { SummaryProvider } from '@shared/types'
import { api } from '../lib/api'
import { useApp } from '../lib/context'
import { CheckIcon } from './icons'

/** Controles compartidos por los Ajustes y el asistente de configuración inicial. */

const KEY_URLS: Record<SummaryProvider, string> = {
  anthropic: 'https://console.anthropic.com/settings/keys',
  openai: 'https://platform.openai.com/api-keys'
}

export function RadioCard({
  checked,
  onSelect,
  title,
  description,
  badge
}: {
  checked: boolean
  onSelect: () => void
  title: string
  description?: string
  /** Etiqueta junto al título (p. ej. «Recomendado»). */
  badge?: string
}): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={onSelect}
      className={`flex-1 rounded-lg border p-3 text-left transition-colors ${
        checked
          ? 'border-accent-500 bg-accent-50 ring-1 ring-accent-500 dark:bg-accent-600/10'
          : 'border-zinc-200 hover:border-zinc-300 dark:border-zinc-700 dark:hover:border-zinc-600'
      }`}
    >
      <div className="flex items-center gap-2 text-sm font-medium">
        {title}
        {badge && (
          <span className="rounded bg-accent-100 px-1.5 py-0.5 text-[10px] font-semibold text-accent-700 uppercase dark:bg-accent-600/20 dark:text-accent-100">
            {badge}
          </span>
        )}
      </div>
      {description && (
        <div className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">{description}</div>
      )}
    </button>
  )
}

export function ApiKeyField({ provider }: { provider: SummaryProvider }): React.JSX.Element {
  const { t } = useTranslation()
  const { settings, setApiKey, notifyError } = useApp()
  const [value, setValue] = useState('')
  const has = provider === 'anthropic' ? settings!.hasAnthropicKey : settings!.hasOpenAIKey

  async function save(key: string | null): Promise<void> {
    try {
      await setApiKey(provider, key)
      setValue('')
    } catch (err) {
      notifyError(err)
    }
  }

  return (
    <div>
      <div className="mb-2 flex items-center gap-2">
        {has ? (
          <span className="flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
            <CheckIcon size={12} />
            {t('settings.keys.saved')}
          </span>
        ) : (
          <span className="text-xs text-zinc-500">{t('settings.keys.notSet')}</span>
        )}
        <button
          className="ml-auto text-xs text-accent-600 hover:underline"
          onClick={() => void api.openExternal(KEY_URLS[provider])}
        >
          {t('settings.keys.getKey')} ↗
        </button>
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          if (value.trim()) void save(value)
        }}
      >
        <input
          className="input font-mono"
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder={has ? '••••••••••••••••' : t('settings.keys.placeholder')}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <button
          className="btn-primary"
          type="submit"
          disabled={!value.trim() || !settings!.encryptionAvailable}
        >
          {t('settings.keys.save')}
        </button>
        {has && (
          <button className="btn-secondary" type="button" onClick={() => void save(null)}>
            {t('settings.keys.remove')}
          </button>
        )}
      </form>
    </div>
  )
}
