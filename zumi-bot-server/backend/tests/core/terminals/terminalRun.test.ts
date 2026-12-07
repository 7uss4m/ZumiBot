import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { RUN_OUTPUT_MAX } from '@zumibot/shared/runBlocks'
import { RunCapture, runShell, terminalRunEnding, terminalRunEvent, type TerminalRunEnd } from '../../../src/core/terminals/terminalRun'

const ID = 't_00000000aa'
const start = `\x1b]777;zumibot-run;${ID};start\x07`
const end = (code: number) => `\x1b]777;zumibot-run;${ID};end;${code}\x07`

describe('runShell', () => {
  // /bin/sh: a Windows-native server has no terminals at all.
  it.skipIf(process.platform === 'win32')(
    'runs the command in the given shell, prints both markers with its exit code, then hands over to a login shell',
    () => {
      const sh = runShell('/bin/sh', 'echo hi; exit 3', ID)
      // stdin is empty, so the login shell at the end reads EOF and exits.
      const r = spawnSync(sh.file, sh.args, { input: '', encoding: 'utf8', env: { PATH: process.env.PATH } })
      const cap = new RunCapture(ID)
      expect(cap.feed(r.stdout)).toBe(3)
      expect(cap.output().text).toBe('hi\n')
      // The shown command line comes before the start marker, so it is not output.
      expect(r.stdout.indexOf('echo hi; exit 3')).toBeLessThan(r.stdout.indexOf(start))
    }
  )

  it('passes the command as an argument, never through the script text', () => {
    const sh = runShell('/bin/bash', `echo "a'b"`, ID)
    expect(sh.file).toBe('/bin/sh')
    expect(sh.args.slice(-3)).toEqual(['/bin/bash', `echo "a'b"`, ID])
  })
})

describe('RunCapture', () => {
  it('keeps only what lies between the markers, across chunk splits', () => {
    const cap = new RunCapture(ID)
    const all = `$ cmd\r\n${start}line 1\r\nline 2\r\n${end(0)}prompt$ `
    let code: number | null = null
    for (const ch of all.match(/[\s\S]{1,3}/g)!) code = cap.feed(ch) ?? code
    expect(code).toBe(0)
    expect(cap.done).toBe(true)
    expect(cap.output()).toEqual({ text: 'line 1\r\nline 2\r\n', cut: false })
    // Once done, later output (the interactive shell) changes nothing.
    expect(cap.feed(end(5))).toBeNull()
  })

  it('ignores another tab id and a marker without its terminator yet', () => {
    const cap = new RunCapture(ID)
    expect(cap.feed(`${start}x\x1b]777;zumibot-run;t_ffffffffff;end;1\x07`)).toBeNull()
    expect(cap.feed(`\x1b]777;zumibot-run;${ID};end;4`)).toBeNull()
    expect(cap.feed('2\x07')).toBe(42)
  })

  it('keeps a bounded tail and says it was cut', () => {
    const cap = new RunCapture(ID)
    cap.feed(start)
    cap.feed('a'.repeat(RUN_OUTPUT_MAX * 5))
    cap.feed(end(0))
    expect(cap.output().cut).toBe(true)
    expect(cap.output().text.length).toBeLessThanOrEqual(RUN_OUTPUT_MAX * 4)
  })
})

describe('terminalRunEvent', () => {
  const base: TerminalRunEnd = {
    chatId: 'c',
    id: ID,
    messageId: 'm1',
    command: 'echo SECRET',
    cwd: '/w',
    agent: 'dev',
    startedAt: 1,
    endedAt: 2,
    ...terminalRunEnding({ kind: 'marker', code: 0 }),
    raw: '\x1b[31mSECRET here\x1b[0m\r\n',
    rawCut: false
  }

  it('cleans escapes and line ends, and scrubs the command and output', () => {
    const e = terminalRunEvent(base, new Map([['SECRET', '[vault:k]']]))
    expect(e.output).toBe('[vault:k] here\n')
    expect(e.command).toBe('echo [vault:k]')
    expect(e.cut).toBe(false)
  })

  it('drops the partial first line of a cut tail', () => {
    expect(terminalRunEvent({ ...base, raw: 'partial\r\nwhole\r\n', rawCut: true }, new Map()).output).toBe('whole\n')
  })

  it('sends no output when the end sends no message', () => {
    const e = terminalRunEvent({ ...base, ...terminalRunEnding({ kind: 'other', by: 'archive' }) }, new Map())
    expect(e).toMatchObject({ end: null, output: '', cut: false, outcome: 'interrupted', error: 'stopped at archive' })
  })
})

describe('terminalRunEnding', () => {
  it('maps each way a Run tab ends', () => {
    expect(terminalRunEnding({ kind: 'marker', code: 0 })).toEqual({ end: { kind: 'exit', code: 0 }, outcome: 'ok', error: null })
    expect(terminalRunEnding({ kind: 'marker', code: 2 })).toEqual({
      end: { kind: 'exit', code: 2 },
      outcome: 'error',
      error: 'exit code 2'
    })
    expect(terminalRunEnding({ kind: 'closed' })).toEqual({
      end: { kind: 'stopped', by: 'user' },
      outcome: 'interrupted',
      error: 'stopped by the user'
    })
    expect(terminalRunEnding({ kind: 'other', by: 'idle' }).end).toBeNull()
  })
})
