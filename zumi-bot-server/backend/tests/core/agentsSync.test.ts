import { resolve } from 'node:path'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAgentsSync, detectRemovals, detectRenames } from '../../src/core/agents/agentsSync'
import type { AgentSummary } from '@zumibot/shared/types'
import { RecordingStore, recordingHooks } from '../../src/core/browser/recordingStore'
import type { BrowserAction } from '@zumibot/shared/browserRecording'

// The sync keys agents by resolved path, which gains a drive letter and backslashes on Windows.
const abs = (p: string): string => resolve(p)

const a = (filePath: string, name: string, over: Partial<AgentSummary> = {}): AgentSummary => ({
  filePath,
  name,
  description: 'd',
  color: null,
  icon: null,
  error: null,
  builtIn: false,
  ...over
})

describe('agentsSync', () => {
  it('detects a name change at the same path', () => {
    const { renames, next } = detectRenames(new Map([[abs('/d/x/x.md'), 'old']]), [a('/d/x/x.md', 'new')])
    expect(renames).toEqual([{ from: 'old', to: 'new' }])
    expect([...next]).toEqual([[abs('/d/x/x.md'), 'new']])
  })

  it('ignores new, removed and moved agents', () => {
    const prev = new Map([
      [abs('/d/a.md'), 'a'],
      [abs('/d/gone.md'), 'gone']
    ])
    expect(detectRenames(prev, [a('/d/b.md', 'a'), a('/d/c.md', 'c')]).renames).toEqual([])
  })

  it('ignores a rename while another agent still has the old name', () => {
    const prev = new Map([[abs('/d/a.md'), 'old']])
    expect(detectRenames(prev, [a('/d/a.md', 'new'), a('/d/b.md', 'old')]).renames).toEqual([])
  })

  it('ignores entries with errors and the built-in agent', () => {
    const prev = new Map([
      [abs('/d/a.md'), 'old'],
      [abs('/d/zumi-bot.md'), 'zumi-bot']
    ])
    const list = [a('/d/a.md', 'a', { error: 'bad' }), a('/d/zumi-bot.md', 'x', { builtIn: true })]
    expect(detectRenames(prev, list).renames).toEqual([])
  })

  it('changed() restores the built-in, moves chats and notifies', async () => {
    const calls: string[] = []
    let list = [a('/d/x/x.md', 'old')]
    const sync = createAgentsSync({
      ensureBuiltIn: async () => {
        calls.push('ensure')
      },
      list: async () => {
        calls.push('list')
        return list
      },
      rename: async (f, t) => {
        calls.push(`rename ${f}->${t}`)
      },
      notify: (r) => {
        calls.push(`notify ${JSON.stringify(r)}`)
      },
      onError: (e) => {
        throw e
      }
    })
    await sync.start()
    list = [a('/d/x/x.md', 'new')]
    await sync.changed()
    expect(calls).toEqual(['ensure', 'list', 'ensure', 'list', 'rename old->new', 'notify [{"from":"old","to":"new"}]'])
  })

  it('changed() runs one call at a time', async () => {
    let active = 0
    let maxActive = 0
    const sync = createAgentsSync({
      ensureBuiltIn: async () => {},
      list: async () => {
        active++
        maxActive = Math.max(maxActive, active)
        await new Promise((r) => setTimeout(r, 20))
        active--
        return []
      },
      rename: async () => {},
      notify: () => {},
      onError: (e) => {
        throw e
      }
    })
    await Promise.all([sync.changed(), sync.changed(), sync.changed()])
    expect(maxActive).toBe(1)
  })

  it('reports an error and keeps running later changes', async () => {
    const errors: unknown[] = []
    const notify = vi.fn()
    let fail = true
    const sync = createAgentsSync({
      ensureBuiltIn: async () => {
        if (fail) throw new Error('EACCES')
      },
      list: async () => [],
      rename: async () => {},
      notify,
      onError: (e) => errors.push(e)
    })
    await sync.changed()
    fail = false
    await sync.changed()
    expect(errors).toHaveLength(1)
    expect(notify).toHaveBeenCalledWith([])
  })
  it('start() still seeds prev when ensureBuiltIn fails', async () => {
    const errors: unknown[] = []
    const notify = vi.fn()
    const rename = vi.fn(async () => {})
    let list = [a('/d/x/x.md', 'old')]
    const sync = createAgentsSync({
      ensureBuiltIn: async () => {
        throw new Error('EACCES')
      },
      list: async () => list,
      rename,
      notify,
      onError: (e) => errors.push(e)
    })
    await sync.start()
    list = [a('/d/x/x.md', 'new')]
    await sync.changed()
    expect(errors).toHaveLength(2)
    expect(rename).toHaveBeenCalledWith('old', 'new')
    expect(notify).toHaveBeenCalledWith([{ from: 'old', to: 'new' }])
  })

  it('changed() with a failing ensureBuiltIn still lists, renames and notifies', async () => {
    const errors: unknown[] = []
    const notify = vi.fn()
    const rename = vi.fn(async () => {})
    let list = [a('/d/x/x.md', 'old')]
    const sync = createAgentsSync({
      ensureBuiltIn: async () => {
        throw new Error('EACCES')
      },
      list: async () => list,
      rename,
      notify,
      onError: (e) => errors.push(e)
    })
    await sync.start()
    list = [a('/d/x/x.md', 'new')]
    await sync.changed()
    expect(rename).toHaveBeenCalledWith('old', 'new')
    expect(notify).toHaveBeenCalledWith([{ from: 'old', to: 'new' }])
  })

  it('a throwing rename is reported, notify still fires with the successes, and the failure retries', async () => {
    const errors: unknown[] = []
    const notify = vi.fn()
    let failB = true
    const rename = vi.fn(async (f: string) => {
      if (f === 'b' && failB) throw new Error('boom')
    })
    let list = [a('/d/a.md', 'a'), a('/d/b.md', 'b')]
    const sync = createAgentsSync({
      ensureBuiltIn: async () => {},
      list: async () => list,
      rename,
      notify,
      onError: (e) => errors.push(e)
    })
    await sync.start()
    list = [a('/d/a.md', 'a2'), a('/d/b.md', 'b2')]
    await sync.changed()
    expect(errors).toHaveLength(1)
    expect(notify).toHaveBeenLastCalledWith([{ from: 'a', to: 'a2' }])
    failB = false
    await sync.changed()
    expect(notify).toHaveBeenLastCalledWith([{ from: 'b', to: 'b2' }])
  })

  it('a throwing onError does not wedge later calls', async () => {
    const notify = vi.fn()
    let fail = true
    const sync = createAgentsSync({
      ensureBuiltIn: async () => {},
      list: async () => {
        if (fail) throw new Error('x')
        return []
      },
      rename: async () => {},
      notify,
      onError: () => {
        throw new Error('onError broke')
      }
    })
    await expect(sync.changed()).resolves.toBeUndefined()
    fail = false
    await sync.changed()
    expect(notify).toHaveBeenCalledWith([])
  })

  describe('detectRemovals', () => {
    it('reports a name whose path left the list', () => {
      const r = detectRemovals(
        new Map([
          [abs('/d/gone.md'), 'gone'],
          [abs('/d/a.md'), 'a']
        ]),
        [a('/d/a.md', 'a')]
      )
      expect(r.removed).toEqual(['gone'])
      expect([...r.known]).toEqual([[abs('/d/a.md'), 'a']])
    })

    it('keeps the last good name for a present file that fails to parse', () => {
      const r = detectRemovals(new Map([[abs('/d/a.md'), 'a']]), [a('/d/a.md', 'broken', { error: 'bad' })])
      expect(r.removed).toEqual([])
      expect([...r.known]).toEqual([[abs('/d/a.md'), 'a']])
    })

    it('does not add a new errored entry', () => {
      expect([...detectRemovals(new Map(), [a('/d/n.md', 'n', { error: 'bad' })]).known]).toEqual([])
    })

    it('keeps a name another file now holds', () => {
      const r = detectRemovals(new Map([[abs('/d/a.md'), 'x']]), [a('/d/b.md', 'x')])
      expect(r.removed).toEqual([])
    })

    it('never removes the built-in', () => {
      const r = detectRemovals(new Map([[abs('/d/b.md'), 'zumi-bot']]), [a('/d/b.md', 'zumi-bot', { builtIn: true })])
      expect(r.removed).toEqual([])
      expect([...r.known]).toEqual([])
    })
  })

  it('changed() calls removed with the names of deleted files only', async () => {
    let list = [a('/d/gone.md', 'gone'), a('/d/x.md', 'x')]
    const removed = vi.fn(async () => {})
    const sync = createAgentsSync({
      ensureBuiltIn: async () => {},
      list: async () => list,
      rename: async () => {},
      notify: () => {},
      removed,
      onError: (e) => {
        throw e
      }
    })
    await sync.start()
    list = [a('/d/x.md', 'x', { error: 'bad frontmatter' })]
    await sync.changed()
    expect(removed).toHaveBeenCalledTimes(1)
    expect(removed).toHaveBeenCalledWith(['gone'])
  })

  it("start() forgets rules of agents deleted while the server was off, never Zumi Bot's", async () => {
    const removed = vi.fn(async () => {})
    const sync = createAgentsSync({
      // The built-in failed to restore, so Zumi Bot is not listed: its rules still stay.
      ensureBuiltIn: async () => {},
      list: async () => [a('/d/x.md', 'x')],
      rename: async () => {},
      notify: () => {},
      removed,
      remembered: () => ['x', 'gone', 'zumi-bot'],
      onError: (e) => {
        throw e
      }
    })
    await sync.start()
    expect(removed).toHaveBeenCalledTimes(1)
    expect(removed).toHaveBeenCalledWith(['gone'])
  })

  it('start() forgets nothing while a listed file is broken', async () => {
    const removed = vi.fn(async () => {})
    const sync = createAgentsSync({
      ensureBuiltIn: async () => {},
      list: async () => [a('/d/x.md', 'x'), a('/d/y.md', 'y', { error: 'bad' })],
      rename: async () => {},
      notify: () => {},
      removed,
      remembered: () => ['x', 'gone'],
      onError: (e) => {
        throw e
      }
    })
    await sync.start()
    expect(removed).not.toHaveBeenCalled()
  })

  it('start() writes nothing when every remembered agent is listed', async () => {
    const removed = vi.fn(async () => {})
    const sync = createAgentsSync({
      ensureBuiltIn: async () => {},
      list: async () => [a('/d/x.md', 'x')],
      rename: async () => {},
      notify: () => {},
      removed,
      remembered: () => ['x'],
      onError: (e) => {
        throw e
      }
    })
    await sync.start()
    expect(removed).not.toHaveBeenCalled()
  })

  it('changed() does not call removed for a broken frontmatter alone', async () => {
    let list = [a('/d/x.md', 'x')]
    const removed = vi.fn(async () => {})
    const sync = createAgentsSync({
      ensureBuiltIn: async () => {},
      list: async () => list,
      rename: async () => {},
      notify: () => {},
      removed,
      onError: (e) => {
        throw e
      }
    })
    await sync.start()
    list = [a('/d/x.md', 'x', { error: 'bad' })]
    await sync.changed()
    expect(removed).not.toHaveBeenCalled()
  })
})

it('preserves a browser agent name through a malformed file so a later external rename still moves its profile', async () => {
  let list = [a('/d/helper.md', 'helper')]
  const rename = vi.fn(async () => {})
  const removed = vi.fn(async () => {})
  const sync = createAgentsSync({
    ensureBuiltIn: async () => {},
    list: async () => list,
    rename,
    removed,
    remembered: () => ['helper'],
    notify: () => {},
    onError: (e) => {
      throw e
    }
  })
  await sync.start()
  list = [a('/d/helper.md', 'helper', { error: 'Malformed frontmatter' })]
  await sync.changed()
  expect(removed).not.toHaveBeenCalled()
  list = [a('/d/helper.md', 'renamed')]
  await sync.changed()
  expect(rename).toHaveBeenCalledWith('helper', 'renamed')
})

it('reconciles preserved browser mappings after a startup-malformed file is actually deleted', async () => {
  let list = [a('/d/mismatched-file.md', 'mismatched-file', { error: 'Malformed frontmatter' })]
  const removed = vi.fn(async () => {})
  const sync = createAgentsSync({
    ensureBuiltIn: async () => {},
    list: async () => list,
    rename: async () => {},
    removed,
    remembered: () => ['canonical-agent-name'],
    notify: () => {},
    onError: (e) => {
      throw e
    }
  })
  await sync.start()
  expect(removed).not.toHaveBeenCalled()
  list = []
  await sync.changed()
  expect(removed).toHaveBeenCalledWith(['canonical-agent-name'])
})

describe('browser recordings follow the agent pipeline', () => {
  let dir: string
  let store: RecordingStore
  let told: number
  let n: number
  const click: BrowserAction = { op: 'click', target: { role: 'button', name: 'Save', nth: 0 } }
  const keep = (agent: string) => store.add({ agent, title: 'T', startUrl: 'https://x.test/', steps: [click] })
  const agentsOf = async () => (await store.list()).map((r) => r.agent).sort()

  beforeEach(async () => {
    dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-rec-sync-'))
    n = 0
    store = new RecordingStore(join(dir, 'browser-recordings.json'), { newId: () => `r${++n}`, log: () => {} })
    told = 0
  })
  afterEach(async () => fs.rm(dir, { recursive: true, force: true }))

  const syncOf = (getList: () => AgentSummary[]) => {
    const hooks = recordingHooks(store, () => void told++)
    return createAgentsSync({
      ensureBuiltIn: async () => {},
      list: async () => getList(),
      rename: (f, t) => hooks.renamed(f, t),
      removed: (names) => hooks.removed(names),
      remembered: () => store.agents(),
      notify: () => {},
      onError: (e) => {
        throw e
      }
    })
  }

  it('an agent renamed outside the app takes its recordings along and tells the tabs', async () => {
    await keep('old')
    await keep('other')
    let list = [a('/d/x/x.md', 'old'), a('/d/o/o.md', 'other')]
    const sync = syncOf(() => list)
    await sync.start()
    list = [a('/d/x/x.md', 'new'), a('/d/o/o.md', 'other')]
    await sync.changed()
    expect(await agentsOf()).toEqual(['new', 'other'])
    expect(told).toBe(1)
  })

  it('an agent whose file is deleted loses its recordings, and the tabs are told', async () => {
    await keep('gone')
    await keep('stays')
    let list = [a('/d/g/g.md', 'gone'), a('/d/s/s.md', 'stays')]
    const sync = syncOf(() => list)
    await sync.start()
    list = [a('/d/s/s.md', 'stays')]
    await sync.changed()
    expect(await agentsOf()).toEqual(['stays'])
    expect(told).toBe(1)
  })

  it('recordings of an agent deleted while the server was off go at start', async () => {
    await keep('gone')
    await keep('stays')
    // The server's own start reads the store once so agents() knows its agents.
    await store.list()
    await syncOf(() => [a('/d/s/s.md', 'stays')]).start()
    expect(await agentsOf()).toEqual(['stays'])
  })

  it('a failing store rejects the rename hook (the pipeline catches it), and the tabs are not told', async () => {
    await keep('old')
    const hooks = recordingHooks(store, () => {})
    vi.spyOn(store, 'renameAgent').mockRejectedValueOnce(new Error('disk'))
    await expect(hooks.renamed('old', 'new')).rejects.toThrow('disk')
  })

  describe('onRecordingEnded', () => {
    const steps: BrowserAction[] = [{ op: 'open', url: 'https://x.test/' }, click]
    it('skips an empty draft and one holding only its open: nothing stored, nobody told', async () => {
      const hooks = recordingHooks(store, () => void told++)
      expect(await hooks.ended('a', [], 'https://x.test/')).toBeUndefined()
      expect(await hooks.ended('a', [steps[0]], 'https://x.test/', 'Shop')).toBeUndefined()
      expect(await store.list()).toEqual([])
      expect(told).toBe(0)
    })
    it('stores a real draft, tells the tabs after the add, and returns the id', async () => {
      let atTelling: number | undefined
      const hooks = recordingHooks(
        store,
        () => {
          told++
          void store.list().then((l) => (atTelling = l.length))
        },
        () => Date.UTC(2026, 10, 29)
      )
      const id = await hooks.ended('a', steps, 'https://x.test/', 'Shop login')
      expect(id).toBe('r1')
      expect(told).toBe(1)
      expect(await store.get('r1')).toMatchObject({ agent: 'a', title: 'Shop login · 2026-11-29', startUrl: 'https://x.test/', steps })
      await vi.waitFor(() => expect(atTelling).toBe(1))
    })
    it('a store failure rejects and tells nobody', async () => {
      const hooks = recordingHooks(store, () => void told++)
      vi.spyOn(store, 'add').mockRejectedValueOnce(new Error('disk'))
      await expect(hooks.ended('a', steps, 'https://x.test/')).rejects.toThrow('disk')
      expect(told).toBe(0)
    })
  })
})
