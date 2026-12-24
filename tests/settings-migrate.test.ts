import { describe, expect, it } from 'vitest'
import { resolveSetupCompleted } from '../src/main/settings-migrate'

describe('resolveSetupCompleted', () => {
  it('shows the setup on a fresh install', () => {
    expect(resolveSetupCompleted(null)).toBe(false)
  })

  it('skips the setup for installs that predate it', () => {
    expect(resolveSetupCompleted({ theme: 'dark' })).toBe(true)
    expect(resolveSetupCompleted({})).toBe(true)
  })

  it('keeps an explicit value', () => {
    expect(resolveSetupCompleted({ setupCompleted: false })).toBe(false)
    expect(resolveSetupCompleted({ setupCompleted: true })).toBe(true)
  })
})
