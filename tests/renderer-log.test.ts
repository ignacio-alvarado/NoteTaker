/**
 * Líneas de log que llegan de la interfaz: validación, recorte y límite por minuto.
 */
import { describe, expect, it } from 'vitest'
import { createRendererLogSink, type RendererLogLevel } from '../src/main/renderer-log'

function sink(opts: { max?: number; clock?: { t: number } } = {}): {
  fn: ReturnType<typeof createRendererLogSink>
  lines: Array<[RendererLogLevel, string, string]>
  clock: { t: number }
} {
  const lines: Array<[RendererLogLevel, string, string]> = []
  const clock = opts.clock ?? { t: 0 }
  const fn = createRendererLogSink({
    write: (level, scope, message) => lines.push([level, scope, message]),
    maxPerWindow: opts.max,
    now: () => clock.t
  })
  return { fn, lines, clock }
}

describe('createRendererLogSink', () => {
  it('writes valid lines under the renderer scope', () => {
    const { fn, lines } = sink()
    fn('error', 'toast', 'NETWORK (auth.openai.com: timeout)')
    expect(lines).toEqual([['error', 'renderer/toast', 'NETWORK (auth.openai.com: timeout)']])
  })

  it('ignores malformed payloads', () => {
    const { fn, lines } = sink()
    fn('debug', 'x', 'y')
    fn('error', 42, 'y')
    fn('error', 'x', { evil: true })
    fn(undefined, undefined, undefined)
    expect(lines).toHaveLength(0)
  })

  it('cleans the scope and truncates long messages', () => {
    const { fn, lines } = sink()
    fn('warn', '../../etc passwd\n', 'a'.repeat(5000))
    const [, scope, message] = lines[0]
    expect(scope).toBe('renderer/....etcpasswd')
    expect(message.length).toBeLessThan(2100)
    expect(message.endsWith('(truncated)')).toBe(true)
  })

  it('limits lines per window and reports how many were dropped', () => {
    const { fn, lines, clock } = sink({ max: 3 })
    for (let i = 0; i < 10; i++) fn('error', 'loop', `error ${i}`)
    expect(lines).toHaveLength(3)
    clock.t = 60_000
    fn('error', 'loop', 'after the window')
    expect(lines.slice(3)).toEqual([
      ['warn', 'renderer', '7 log lines dropped (rate limit)'],
      ['error', 'renderer/loop', 'after the window']
    ])
  })
})
