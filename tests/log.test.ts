/**
 * Log de diagnóstico: ocultación de rutas, rotación y que escribir nunca rompa la app.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { homedir, tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { describeError, initLog, log, protectPath, redact } from '../src/main/log'

describe('redact', () => {
  it('replaces the home folder with ~', () => {
    const ctx = { home: '/Users/ana', paths: [], caseInsensitive: false }
    expect(redact('read /Users/ana/Library/notetaker/settings.json', ctx)).toBe(
      'read ~/Library/notetaker/settings.json'
    )
  })

  it('hides protected paths and their file name, keeping only the extension', () => {
    const ctx = {
      home: '/Users/ana',
      paths: ['/Users/ana/Meetings/Board call.mp4'],
      caseInsensitive: false
    }
    const out = redact(
      "Input #0 from '/Users/ana/Meetings/Board call.mp4': Invalid data | Board call.mp4",
      ctx
    )
    expect(out).toBe("Input #0 from '<input.mp4>': Invalid data | <input.mp4>")
    expect(out).not.toContain('Board')
    expect(out).not.toContain('ana')
  })

  it('matches Windows paths with either separator and any case', () => {
    const ctx = {
      home: 'C:\\Users\\Ana',
      paths: ['C:\\Users\\Ana\\Desktop\\Entrevista.m4a'],
      caseInsensitive: true
    }
    expect(redact('c:/users/ana/desktop/entrevista.m4a failed', ctx)).toBe('<input.m4a> failed')
    expect(
      redact('C:\\USERS\\ANA\\AppData\\Local\\Programs\\notetaker\\resources\\app.asar', ctx)
    ).toBe('~\\AppData\\Local\\Programs\\notetaker\\resources\\app.asar')
  })
})

describe('log file', () => {
  let dir: string
  const read = (): string => readFileSync(join(dir, 'main.log'), 'utf8')

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'notetaker-log-'))
    initLog(dir)
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('writes one line per entry with level and scope', () => {
    log.error('ffmpeg', 'exited with code 1: line one\nline two')
    const lines = read().trim().split('\n')
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^\S+ ERROR \[ffmpeg\] exited with code 1: line one \| line two$/)
  })

  it('writes a session header', () => {
    log.session({ version: '1.2.3', os: 'win32 10.0.22631', packaged: true })
    expect(read()).toContain('---- session start: version=1.2.3 os=win32 10.0.22631 packaged=true')
  })

  it('never writes a protected path or the home folder', () => {
    const input = join(homedir(), 'Private', 'Salary review.wav')
    const release = protectPath(input)
    log.error('whisper', `could not open ${input}`)
    release()
    log.info('job', `again ${input}`)
    const text = read()
    expect(text).toContain('could not open <input.wav>')
    expect(text.split('\n')[0]).not.toContain('Salary')
    expect(text).not.toContain(homedir())
  })

  it('keeps the error code and cause', () => {
    const err = Object.assign(new Error('spawn whisper-cli.exe EPERM'), { code: 'EPERM' })
    expect(describeError(err)).toBe('spawn whisper-cli.exe EPERM')
    const net = new TypeError('fetch failed', {
      cause: Object.assign(new Error('self-signed certificate'), { code: 'SELF_SIGNED' })
    })
    expect(describeError(net)).toBe('fetch failed (cause: SELF_SIGNED self-signed certificate)')
    expect(describeError(Object.assign(new Error('busy'), { code: 'EBUSY' }))).toBe('EBUSY busy')
  })

  it('rotates the file when it grows too big', () => {
    initLog(dir, { maxBytes: 200 })
    for (let i = 0; i < 10; i++) log.info('test', `line ${i} ${'x'.repeat(40)}`)
    expect(existsSync(join(dir, 'main.old.log'))).toBe(true)
    expect(read().length).toBeLessThan(400)
  })

  it('never throws when the folder cannot be used', () => {
    const notADir = join(dir, 'file')
    writeFileSync(notADir, '')
    initLog(join(notADir, 'logs'))
    expect(() => log.error('test', 'nowhere to write', new Error('x'))).not.toThrow()
    initLog(dir)
    rmSync(dir, { recursive: true, force: true })
    expect(() => log.info('test', 'folder removed')).not.toThrow()
  })
})
