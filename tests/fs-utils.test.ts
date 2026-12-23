import { describe, expect, it } from 'vitest'
import { renameWithRetry } from '../src/main/fs-utils'

describe('renameWithRetry', () => {
  const fsError = (code: string): NodeJS.ErrnoException => Object.assign(new Error(code), { code })

  it('retries while Windows keeps the file locked', async () => {
    let calls = 0
    await renameWithRetry(
      'a',
      'b',
      async () => {
        if (++calls < 3) throw fsError('EPERM')
      },
      [1, 1, 1]
    )
    expect(calls).toBe(3)
  })

  it('gives up after the last attempt and on other errors', async () => {
    let calls = 0
    const locked = async (): Promise<void> => {
      calls++
      throw fsError('EBUSY')
    }
    await expect(renameWithRetry('a', 'b', locked, [1, 1])).rejects.toMatchObject({ code: 'EBUSY' })
    expect(calls).toBe(3)

    calls = 0
    const missing = async (): Promise<void> => {
      calls++
      throw fsError('ENOENT')
    }
    await expect(renameWithRetry('a', 'b', missing, [1, 1])).rejects.toMatchObject({
      code: 'ENOENT'
    })
    expect(calls).toBe(1)
  })
})
