import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { SummaryProvider, TranscriptionEngine } from '@shared/types'
import { api } from '../lib/api'
import { formatBytes } from '../lib/format'
import { useApp } from '../lib/context'
import { CheckIcon } from './icons'
import { ApiKeyField, RadioCard } from './settings-controls'

type SummaryMode = 'chatgpt' | 'apiKey'

function EncryptionNotice(): React.JSX.Element | null {
  const { t } = useTranslation()
  const { settings } = useApp()
  if (settings!.encryptionAvailable) return null
  return (
    <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700 dark:bg-red-950/40 dark:text-red-300">
      {t('settings.keys.encryptionUnavailable')}
    </p>
  )
}

/** Progreso de la descarga del modelo elegido, si está en curso. */
function DownloadProgress({ modelId }: { modelId: string }): React.JSX.Element | null {
  const { t } = useTranslation()
  const { modelDownloads, whisperModels } = useApp()
  const dl = modelDownloads[modelId]
  if (!dl) return null
  const pct = dl.total ? Math.round((dl.received / dl.total) * 100) : null
  const label = whisperModels.find((m) => m.id === modelId)?.label ?? modelId
  return (
    <div className="rounded-lg border border-zinc-200 px-3 py-2.5 dark:border-zinc-800">
      <div className="flex items-center text-xs text-zinc-600 dark:text-zinc-400">
        <span className="flex-1">{t('setup.downloading', { model: label })}</span>
        <span>
          {formatBytes(dl.received)}
          {dl.total ? ` / ${formatBytes(dl.total)}` : ''}
        </span>
      </div>
      <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
        <div
          className="h-full bg-accent-500 transition-[width]"
          style={{ width: `${pct ?? 0}%` }}
        />
      </div>
    </div>
  )
}

function TranscriptionStep({ onContinue }: { onContinue: () => void }): React.JSX.Element {
  const { t } = useTranslation()
  const { settings, updateSettings, whisperModels, modelDownloads, notifyError } = useApp()
  const [engine, setEngine] = useState<TranscriptionEngine>(settings!.transcription.engine)
  const [model, setModel] = useState(settings!.transcription.localModel)
  const [changingModel, setChangingModel] = useState(false)
  const info = whisperModels.find((m) => m.id === model)
  // En local hace falta el catálogo cargado para saber si el modelo ya está instalado.
  const canContinue = engine === 'local' ? Boolean(info) : settings!.hasOpenAIKey

  async function next(): Promise<void> {
    await updateSettings({ transcription: { engine, localModel: model } })
    if (engine === 'local' && info && !info.installed && !modelDownloads[model]) {
      try {
        // Sigue en segundo plano; al terminar, el main lo deja como modelo en uso.
        await api.downloadWhisperModel(model)
      } catch (err) {
        notifyError(err)
      }
    }
    onContinue()
  }

  return (
    <>
      <div>
        <h2 className="text-lg font-semibold">{t('setup.transcription.title')}</h2>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          {t('setup.transcription.subtitle')}
        </p>
      </div>

      <div className="flex gap-2">
        <RadioCard
          checked={engine === 'local'}
          onSelect={() => setEngine('local')}
          title={t('engine.local')}
          badge={t('settings.transcription.recommended')}
          description={t('settings.transcription.engineLocalDesc')}
        />
        <RadioCard
          checked={engine === 'openai'}
          onSelect={() => setEngine('openai')}
          title={t('engine.openai')}
          description={t('settings.transcription.engineOpenAIDesc')}
        />
      </div>

      {engine === 'local' ? (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-2 text-sm">
            {info?.installed && <CheckIcon size={14} className="shrink-0 text-emerald-600" />}
            <span className="flex-1 text-zinc-700 dark:text-zinc-300">
              {info
                ? t(
                    info.installed
                      ? 'setup.transcription.installed'
                      : 'setup.transcription.willDownload',
                    {
                      model: info.label,
                      size: info.sizeMB
                    }
                  )
                : null}
            </span>
            {!changingModel && whisperModels.length > 0 && (
              <button
                className="shrink-0 text-xs text-accent-600 hover:underline"
                onClick={() => setChangingModel(true)}
              >
                {t('setup.transcription.changeModel')}
              </button>
            )}
          </div>
          {changingModel && (
            <div>
              <select className="input" value={model} onChange={(e) => setModel(e.target.value)}>
                {whisperModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} · {m.sizeMB} MB
                    {m.recommended ? ` · ${t('settings.transcription.recommended')}` : ''}
                    {m.installed ? ` · ${t('setup.transcription.installedTag')}` : ''}
                  </option>
                ))}
              </select>
              <p className="hint">{t('settings.transcription.modelsHint')}</p>
            </div>
          )}
          <DownloadProgress modelId={model} />
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <EncryptionNotice />
          <span className="label mb-0">{t('setup.transcription.openaiKey')}</span>
          <ApiKeyField provider="openai" />
          <p className="hint">{t('setup.transcription.openaiKeyHint')}</p>
        </div>
      )}

      <div className="flex justify-end">
        <button className="btn-primary px-5" disabled={!canContinue} onClick={() => void next()}>
          {t('setup.continue')}
        </button>
      </div>
    </>
  )
}

function SummaryStep({
  onBack,
  onFinish
}: {
  onBack: () => void
  onFinish: (patch: { provider: SummaryProvider; openaiAuth?: 'apiKey' | 'account' } | null) => void
}): React.JSX.Element {
  const { t } = useTranslation()
  const { settings, chatgptSigningIn, signInChatGPT, cancelChatGPTSignIn } = useApp()
  const s = settings!
  const [mode, setMode] = useState<SummaryMode>('chatgpt')
  const [keyProvider, setKeyProvider] = useState<SummaryProvider>(
    s.hasOpenAIKey && !s.hasAnthropicKey ? 'openai' : 'anthropic'
  )
  const account = s.chatgptAccount
  const hasKey = keyProvider === 'anthropic' ? s.hasAnthropicKey : s.hasOpenAIKey
  const ready = mode === 'chatgpt' ? Boolean(account) : hasKey

  const patch =
    mode === 'chatgpt'
      ? { provider: 'openai' as const, openaiAuth: 'account' as const }
      : keyProvider === 'openai'
        ? { provider: 'openai' as const, openaiAuth: 'apiKey' as const }
        : { provider: 'anthropic' as const }

  return (
    <>
      <div>
        <h2 className="text-lg font-semibold">{t('setup.summary.title')}</h2>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          {t(mode === 'chatgpt' ? 'setup.summary.subtitle' : 'setup.summary.subtitleApiKey')}
        </p>
      </div>

      {s.transcription.engine === 'local' && (
        <DownloadProgress modelId={s.transcription.localModel} />
      )}
      <EncryptionNotice />

      {mode === 'chatgpt' ? (
        <div className="flex flex-col gap-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
          {account ? (
            <div>
              <p className="flex items-center gap-1.5 text-sm text-emerald-700 dark:text-emerald-400">
                <CheckIcon size={14} className="shrink-0" />
                {t('setup.summary.connected')}
              </p>
              {account.email && <p className="hint">{account.email}</p>}
            </div>
          ) : chatgptSigningIn ? (
            <div className="flex items-center gap-2">
              <span className="flex-1 text-sm text-zinc-500">
                {t('settings.accounts.chatgptWaiting')}
              </span>
              <button className="btn-secondary" onClick={() => void cancelChatGPTSignIn()}>
                {t('common.cancel')}
              </button>
            </div>
          ) : (
            <button
              className="btn-primary w-full py-2.5"
              disabled={!s.encryptionAvailable}
              onClick={() => void signInChatGPT()}
            >
              {t('settings.accounts.chatgptConnect')}
            </button>
          )}
          <p className="hint mt-0">{t('setup.summary.chatgptHint')}</p>
          {!chatgptSigningIn && (
            <button
              className="self-start text-xs text-accent-600 hover:underline"
              onClick={() => setMode('apiKey')}
            >
              {t('setup.summary.useApiKey')}
            </button>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
          <div className="flex gap-2">
            {(['anthropic', 'openai'] as const).map((p) => (
              <RadioCard
                key={p}
                checked={keyProvider === p}
                onSelect={() => setKeyProvider(p)}
                title={t(`provider.${p}`)}
              />
            ))}
          </div>
          <ApiKeyField key={keyProvider} provider={keyProvider} />
          <button
            className="self-start text-xs text-accent-600 hover:underline"
            onClick={() => setMode('chatgpt')}
          >
            {t('setup.summary.useChatGPT')}
          </button>
        </div>
      )}

      <div className="flex items-center gap-2">
        <button className="btn-ghost" disabled={chatgptSigningIn} onClick={onBack}>
          {t('setup.back')}
        </button>
        <button
          className="ml-auto text-xs text-zinc-500 hover:underline"
          onClick={() => onFinish(ready ? patch : null)}
        >
          {t('setup.later')}
        </button>
        <button className="btn-primary px-5" disabled={!ready} onClick={() => onFinish(patch)}>
          {t('setup.finish')}
        </button>
      </div>
    </>
  )
}

/**
 * Asistente del primer arranque: motor de transcripción (con el recomendado ya elegido) y
 * credenciales de resumen (la cuenta de ChatGPT por defecto, o una API key).
 */
export function SetupWizard(): React.JSX.Element {
  const { t } = useTranslation()
  const { updateSettings } = useApp()
  const [step, setStep] = useState<1 | 2>(1)

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-zinc-50 dark:bg-zinc-950">
      <div className="drag h-11 shrink-0" />
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto px-6 pb-11">
        <div className="w-full max-w-xl">
          <div className="mb-6 text-center">
            <h1 className="text-2xl font-semibold tracking-tight">{t('setup.title')}</h1>
            <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">{t('setup.subtitle')}</p>
          </div>
          <div className="card flex flex-col gap-5 p-6 shadow-sm">
            <div className="flex items-center gap-2 text-xs text-zinc-500">
              {[1, 2].map((n) => (
                <span
                  key={n}
                  className={`h-1.5 w-8 rounded-full ${
                    n <= step ? 'bg-accent-500' : 'bg-zinc-200 dark:bg-zinc-800'
                  }`}
                />
              ))}
              <span className="ml-1">{t('setup.step', { current: step, total: 2 })}</span>
            </div>
            {step === 1 ? (
              <TranscriptionStep onContinue={() => setStep(2)} />
            ) : (
              <SummaryStep
                onBack={() => setStep(1)}
                onFinish={(summary) =>
                  void updateSettings({
                    setupCompleted: true,
                    ...(summary ? { summary } : {})
                  })
                }
              />
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
