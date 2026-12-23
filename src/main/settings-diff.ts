import type { Settings } from '@shared/types'

/**
 * Cambios de ajustes en texto para el log: `summary.provider: anthropic -> openai`. Las plantillas
 * personalizadas tienen texto del usuario, así que de ellas solo se indica cuántas hay.
 */
export function describeSettingsChange(before: Settings, after: Settings): string[] {
  const changes: string[] = []
  const compare = (path: string, a: unknown, b: unknown): void => {
    if (a !== b) changes.push(`${path}: ${String(a)} -> ${String(b)}`)
  }
  for (const key of Object.keys(after) as Array<keyof Settings>) {
    if (key === 'customTemplates') {
      const a = before.customTemplates
      const b = after.customTemplates
      if (JSON.stringify(a) !== JSON.stringify(b))
        changes.push(`customTemplates: ${a.length} -> ${b.length} (edited)`)
    } else if (key === 'transcription' || key === 'summary') {
      const a = before[key] as unknown as Record<string, unknown>
      const b = after[key] as unknown as Record<string, unknown>
      for (const sub of Object.keys(b)) compare(`${key}.${sub}`, a[sub], b[sub])
    } else {
      compare(key, before[key], after[key])
    }
  }
  return changes
}
