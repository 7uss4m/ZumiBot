import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { acquireDataLock, processStart, stopLockHolder } from '../src/lock'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cb-lock-'))
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe('acquireDataLock', () => {
  it('second acquire rejects "Another ZumiBot server is using <dir>"', async () => {
    const release = await acquireDataLock(dir)
    await expect(acquireDataLock(dir)).rejects.toThrow(`Another ZumiBot server is using ${dir}`)
    await release()
  })

  it('a stale lock with a dead pid is taken over', async () => {
    await writeFile(join(dir, 'server.lock'), '2147483646\n')
    const release = await acquireDataLock(dir)
    expect((await readFile(join(dir, 'server.lock'), 'utf8')).split(' ')[0]).toMatch(new RegExp(`^${process.pid}\\b`))
    await release()
  })

  it('a garbage lock file counts as stale', async () => {
    await writeFile(join(dir, 'server.lock'), 'not a pid')
    await (
      await acquireDataLock(dir)
    )()
  })

  it('release removes the file and lets the next server in', async () => {
    const release = await acquireDataLock(dir)
    await release()
    await expect(stat(join(dir, 'server.lock'))).rejects.toThrow()
    await (
      await acquireDataLock(dir)
    )()
  })

  it('a lock naming our own pid (left by a previous run, e.g. after a reboot) is taken over', async () => {
    await writeFile(join(dir, 'server.lock'), `${process.pid} 12345\n`)
    await (
      await acquireDataLock(dir)
    )()
  })

  // Start times come from /proc, or ps on a Mac; without them a live pid is always refused.
  it.skipIf(process.platform === 'win32')('a live pid with a different start time is another process and is taken over', async () => {
    await writeFile(join(dir, 'server.lock'), `${process.ppid} 1\n`)
    await (
      await acquireDataLock(dir)
    )()
  })

  it.skipIf(process.platform === 'win32')('a live pid with a matching start time is refused', async () => {
    const start = await processStart(process.ppid)
    expect(start).not.toBeNull()
    await writeFile(join(dir, 'server.lock'), `${process.ppid} ${start}\n`)
    await expect(acquireDataLock(dir)).rejects.toThrow('Another ZumiBot server is using')
  })

  it('sync release removes our file only', async () => {
    const release = await acquireDataLock(dir)
    release.sync()
    await expect(stat(join(dir, 'server.lock'))).rejects.toThrow()
    await writeFile(join(dir, 'server.lock'), '999999999 1\n')
    release.sync()
    expect(await readFile(join(dir, 'server.lock'), 'utf8')).toBe('999999999 1\n')
  })
})

describe.skipIf(process.platform === 'win32')('stopLockHolder', () => {
  let child: ChildProcess | null = null
  afterEach(() => void child?.kill('SIGKILL'))

  /** A process that is up and holds the lock file, as another server would. */
  async function holder(body: string, start?: string): Promise<ChildProcess> {
    const c = spawn(process.execPath, ['-e', `${body}; console.log('up'); setInterval(() => {}, 1000)`], {
      stdio: ['ignore', 'pipe', 'ignore']
    })
    child = c
    await new Promise((r) => c.stdout!.once('data', r))
    await writeFile(join(dir, 'server.lock'), `${c.pid} ${start ?? (await processStart(c.pid!))}\n`)
    return c
  }
  const ended = (c: ChildProcess): boolean => c.exitCode !== null || c.signalCode !== null

  it('stops the holder cleanly, so the lock can be taken', async () => {
    const c = await holder(`process.on('SIGTERM', () => process.exit(7))`)
    await stopLockHolder(dir)
    await (
      await acquireDataLock(dir)
    )()
    await expect.poll(() => c.exitCode).toBe(7)
  })

  it('kills a holder that ignores the clean stop', async () => {
    const c = await holder(`process.on('SIGTERM', () => {})`)
    await stopLockHolder(dir, { graceMs: 200 })
    await expect.poll(() => c.signalCode).toBe('SIGKILL')
  })

  it('never touches a process that only reuses the pid', async () => {
    const c = await holder('', '1')
    await stopLockHolder(dir)
    expect(ended(c)).toBe(false)
  })

  it('refuses a live pid it cannot confirm: no start time in the lock and no answer on the control channel', async () => {
    const c = await holder('')
    await writeFile(join(dir, 'server.lock'), `${c.pid}\n`)
    await expect(stopLockHolder(dir)).rejects.toThrow(`Another ZumiBot server is using ${dir} and could not be stopped`)
    expect(ended(c)).toBe(false)
  })

  it('does nothing without a lock, or with a dead or garbage one', async () => {
    await stopLockHolder(dir)
    await writeFile(join(dir, 'server.lock'), '2147483646 1\n')
    await stopLockHolder(dir)
    await writeFile(join(dir, 'server.lock'), 'not a pid')
    await stopLockHolder(dir)
  })
})
