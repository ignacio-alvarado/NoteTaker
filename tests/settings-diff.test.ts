/**
 * Cambios de ajustes para el log: qué cambió, sin el texto de las plantillas del usuario.
 */
import { describe, expect, it } from 'vitest'
import type { Settings } from '../src/shared/types'
import { describeSettingsChange } from '../src/main/settings-diff'

const base: Settings = {
  uiLanguage: 'es',
  theme: 'system',
  transcription: {
    engine: 'local',
    localModel: 'base',
    language: 'auto',
    threads: 0,
    useGpu: true,
    openaiModel: 'whisper-1'
  },
  summary: {
    provider: 'anthropic',
    openaiAuth: 'apiKey',
    anthropicModel: 'claude',
    openaiModel: 'gpt',
    chatgptModel: '',
    effort: 'medium',
    outputLanguage: 'auto',
    defaultTemplateId: 'general',
    autoSummarize: true
  },
  customTemplates: [],
  autoCheckUpdates: true,
  setupCompleted: true
}

describe('describeSettingsChange', () => {
  it('lists only what changed, with nested paths', () => {
    const after: Settings = {
      ...base,
      theme: 'dark',
      summary: { ...base.summary, provider: 'openai', openaiAuth: 'account' }
    }
    expect(describeSettingsChange(base, after)).toEqual([
      'theme: system -> dark',
      'summary.provider: anthropic -> openai',
      'summary.openaiAuth: apiKey -> account'
    ])
    expect(describeSettingsChange(base, base)).toEqual([])
  })

  it('never includes the text of custom templates', () => {
    const after: Settings = {
      ...base,
      customTemplates: [
        { id: 't1', name: 'Board minutes', prompt: 'Confidential prompt', builtin: false }
      ]
    }
    const out = describeSettingsChange(base, after).join('\n')
    expect(out).toBe('customTemplates: 0 -> 1 (edited)')
    expect(out).not.toContain('Board')
    expect(out).not.toContain('Confidential')
  })
})
