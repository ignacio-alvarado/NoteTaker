import type { Settings } from '@shared/types'

/**
 * Si ya se hizo la configuración inicial. Sin `settings.json` es el primer arranque; con un
 * `settings.json` anterior al asistente (sin el campo), la app ya estaba en uso y no se muestra.
 */
export function resolveSetupCompleted(saved: Partial<Settings> | null): boolean {
  if (!saved) return false
  return saved.setupCompleted ?? true
}
