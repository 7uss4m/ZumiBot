import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDiagnostics, folderBytes, type DiagnosticsDeps } from '../../../src/core/diagnostics/diagnostics'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'zb-diag-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

function deps(over: Partial<DiagnosticsDeps> = {}): DiagnosticsDeps {
  let t = 1_000
  return {
    dataDir: dir,
    home: '/home/u',
    locateClaude: async () => '/bin/claude',
    locateCodex: async () => null,
    version: async (bin) => (bin === '/bin/claude' ? '2.1.322 (Claude Code)\n' : 'codex-cli 0.164.0\n'),
    loadout: async () => ({ servers: [], errors: {} }),
    statfs: async () => ({ bavail: 10, blocks: 40, bsize: 4096 }),
    folderBytes: async () => 1234,
    serverUptimeSec: () => 61.9,
    hostUptimeSec: () => 3600.2,
    now: () => (t += 1),
    ...over
  }
}

describe('diagnostics report', () => {
  it('reports versions, data size, disk, uptime and no mark yet', async () => {
    const r = await createDiagnostics(deps({ locateCodex: async () => '/bin/codex' })).report()
    expect(r.claude).toEqual({ path: '/bin/claude', version: '2.1.322' })
    expect(r.codex).toEqual({ path: '/bin/codex', version: '0.164.0' })
    expect(r.dataBytes).toBe(1234)
    expect(r.disk).toEqual({ free: 40960, total: 163840 })
    expect(r.serverUptimeSec).toBe(61)
    expect(r.hostUptimeSec).toBe(3600)
    expect(r.checkedClaude).toBeNull()
  })

  it('a missing CLI, a failed --version, statfs or walk read as unknown, never as an error', async () => {
    const d = createDiagnostics(
      deps({
        locateClaude: async () => {
          throw new Error('x')
        },
        locateCodex: async () => '/bin/codex',
        version: async () => {
          throw new Error('boom')
        },
        statfs: async () => {
          throw new Error('ENOSYS')
        },
        folderBytes: async () => {
          throw new Error('EACCES')
        }
      })
    )
    const r = await d.report()
    expect(r.claude).toEqual({ path: null, version: null })
    expect(r.codex).toEqual({ path: '/bin/codex', version: null })
    expect(r.disk).toBeNull()
    expect(r.dataBytes).toBeNull()
  })

  it('walks the data folder once a minute, and calls made together share the walk', async () => {
    let now = 0
    const walk = vi.fn(async () => 5)
    const d = createDiagnostics(deps({ folderBytes: walk, now: () => now }))
    await Promise.all([d.report(), d.report()])
    expect(walk).toHaveBeenCalledTimes(1)
    now = 59_000
    await d.report()
    expect(walk).toHaveBeenCalledTimes(1)
    now = 61_000
    await d.report()
    expect(walk).toHaveBeenCalledTimes(2)
  })
})

describe('diagnostics markChecked', () => {
  it('stores the current Claude Code version per machine, read back by the next report', async () => {
    const d = createDiagnostics(deps())
    expect(await d.markChecked()).toBe('2.1.322')
    expect(JSON.parse(await readFile(join(dir, 'diagnostics.json'), 'utf8'))).toEqual({ checkedClaude: '2.1.322' })
    expect((await d.report()).checkedClaude).toBe('2.1.322')
  })

  it('refuses when Claude Code reports no version, and writes nothing', async () => {
    const d = createDiagnostics(deps({ version: async () => 'garbage' }))
    await expect(d.markChecked()).rejects.toThrow(/Claude Code/)
    await expect(readFile(join(dir, 'diagnostics.json'), 'utf8')).rejects.toThrow()
  })

  it('an unreadable mark file reads as no mark', async () => {
    await writeFile(join(dir, 'diagnostics.json'), '{nope')
    expect((await createDiagnostics(deps()).report()).checkedClaude).toBeNull()
  })
})

describe('diagnostics servers', () => {
  it('passes the home folder and refresh on, and keeps only name, status and source', async () => {
    const loadout = vi.fn(async () => ({
      servers: [
        {
          name: 'gh',
          status: 'connected',
          source: 'user',
          transport: 'stdio',
          plugin: null,
          tools: ['a'],
          scope: 'user',
          note: null,
          connector: null
        }
      ],
      errors: {}
    }))
    const r = await createDiagnostics(deps({ loadout: loadout as unknown as DiagnosticsDeps['loadout'] })).servers(true)
    expect(loadout).toHaveBeenCalledWith('/home/u', true)
    expect(r.servers).toEqual([{ name: 'gh', status: 'connected', source: 'user' }])
    expect(r.error).toBeNull()
  })

  it('a section error or a thrown probe gives a fixed sentence and no rows', async () => {
    const withErr = await createDiagnostics(deps({ loadout: async () => ({ servers: [], errors: { servers: 'Timed out.' } }) })).servers(
      false
    )
    expect(withErr).toMatchObject({ servers: [], error: 'Timed out.' })
    const thrown = await createDiagnostics(
      deps({
        loadout: async () => {
          throw new Error('/secret/path leaked')
        }
      })
    ).servers(false)
    expect(thrown.error).toMatch(/could not list/)
    expect(thrown.error).not.toMatch(/secret/)
  })
})

describe('folderBytes', () => {
  it('sums nested files and counts a link as itself, not its target', async () => {
    await mkdir(join(dir, 'a/b'), { recursive: true })
    await writeFile(join(dir, 'a/one'), 'x'.repeat(10))
    await writeFile(join(dir, 'a/b/two'), 'y'.repeat(20))
    const big = await mkdtemp(join(tmpdir(), 'zb-diag-out-'))
    try {
      await writeFile(join(big, 'huge'), 'z'.repeat(5000))
      await symlink(big, join(dir, 'link'))
      const n = await folderBytes(dir)
      expect(n).toBeGreaterThanOrEqual(30)
      expect(n).toBeLessThan(5000)
    } finally {
      await rm(big, { recursive: true, force: true })
    }
  })

  it('a missing folder is 0', async () => {
    expect(await folderBytes(join(dir, 'nope'))).toBe(0)
  })
})
