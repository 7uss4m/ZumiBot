import { existsSync } from 'node:fs'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isLocked } from '@zumibot/shared/teleport'
import { git, Machine, pair, project, user } from './twoServers'

let pc: Machine
let vps: Machine
let ids: { out: string; in: string }
let work: Awaited<ReturnType<typeof project>>

beforeEach(async () => {
  vi.stubEnv('ZUMIBOT_TEST_PEER_HTTP', '1')
  pc = await Machine.make('pc')
  vps = await Machine.make('vps')
  ids = await pair(pc, vps)
  work = await project(pc, vps)
})
afterEach(async () => {
  await pc.remove()
  await vps.remove()
  vi.unstubAllEnvs()
})

const usable = async (m: Machine): Promise<boolean> => {
  const c = await m.chat(work.id)
  return !!c && !isLocked(c)
}
const state = async (m: Machine): Promise<string | undefined> => (await m.chat(work.id))?.teleport?.state
const until = (fn: () => Promise<void>): Promise<void> => vi.waitFor(fn, { timeout: 15_000, interval: 25 })
const status = async (dir: string): Promise<string[]> => (await git(['status', '--porcelain'], dir)).stdout.trimEnd().split('\n').sort()
const move = (ignored: string[] = []) => pc.service.move(work.id, { id: ids.out, dir: 'out' }, { ignored })
const moved = async (): Promise<void> => {
  await move()
  await until(async () => expect(await state(pc)).toBe('away'))
  await until(async () => expect(pc.transfers.ofChat(work.id)).toBeNull())
}

describe('there and back', () => {
  it('moves the chat with its session, staged, unstaged and new files, and brings later work home in place', async () => {
    const before = await status(work.folder)
    await moved()
    const there = (await vps.chat(work.id))!
    expect(there).toMatchObject({ title: 'Work', teleport: { state: 'here', peer: { dir: 'in', label: 'pc' } } })
    expect(there.cwd).not.toBe(work.there)
    expect(await status(there.cwd)).toEqual(before)
    expect(await readFile(join(there.cwd, 'b.txt'), 'utf8')).toBe('unstaged\n')
    expect(existsSync(join(there.cwd, '.env'))).toBe(false)
    expect(await status(work.there)).toEqual([''])
    expect((await vps.store.loadItems(work.id)).map((i) => i.type)).toEqual(['user', 'notice'])
    expect(there.movedNote).toEqual({ from: work.folder, to: there.cwd })
    const found = (await readdir(join(vps.claude, 'projects'), { recursive: true })).some((f) => f.endsWith(`${there.sessionId}.jsonl`))
    expect(found).toBe(true)
    expect([await usable(pc), await usable(vps)]).toEqual([false, true])
    expect(pc.ended).toEqual([work.id])
    expect(vps.audits).toEqual([work.id])

    await writeFile(join(there.cwd, 'b.txt'), 'from the vps\n')
    await vps.store.saveItems(work.id, [...(await vps.store.loadItems(work.id)), user('u2', 'more')])
    await pc.service.bringBack(work.id, { ignored: [] })
    await until(async () => expect(await state(vps)).toBe('away'))
    const home = (await pc.chat(work.id))!
    expect(home.teleport).toBeUndefined()
    expect(home.cwd).toBe(work.folder)
    expect(await readFile(join(work.folder, 'b.txt'), 'utf8')).toBe('from the vps\n')
    expect(await readFile(join(work.folder, '.env'), 'utf8')).toBe('SECRET=1\n')
    expect((await git(['branch', '--show-current'], work.folder)).stdout.trim()).toBe('main')
    expect(await status(work.folder)).toEqual(before)
    expect((await pc.store.loadItems(work.id)).some((i) => i.id === 'u2')).toBe(true)
    expect([await usable(pc), await usable(vps)]).toEqual([true, false])
    expect(pc.logs.concat(vps.logs)).toEqual([])
  })

  it('goes there a second time', async () => {
    await moved()
    await pc.service.bringBack(work.id, { ignored: [] })
    await until(async () => expect(await state(vps)).toBe('away'))
    // The other side is away a moment before this one has dropped its finished transfer.
    await until(async () => expect(pc.transfers.ofChat(work.id)).toBeNull())
    await moved()
    expect(await state(vps)).toBe('here')
  })

  it('names ignored files, and sends only a ticked one', async () => {
    const check = await pc.service.check(work.id, { id: ids.out, dir: 'out' })
    expect(check.ignored.map((f) => f.path)).toEqual(['.env'])
    expect(check.blocks).toEqual([])
    await move(['.env', '../../outside'])
    await until(async () => expect(await state(pc)).toBe('away'))
    expect(await readFile(join((await vps.chat(work.id))!.cwd, '.env'), 'utf8')).toBe('SECRET=1\n')
  })

  it('never overwrites a folder that changed while the chat was away', async () => {
    await moved()
    await writeFile(join(work.folder, 'b.txt'), 'edited at home\n')
    await pc.service.bringBack(work.id, { ignored: [] })
    await until(async () => expect(await usable(pc)).toBe(true))
    const home = (await pc.chat(work.id))!
    expect(home.cwd).not.toBe(work.folder)
    expect(await readFile(join(work.folder, 'b.txt'), 'utf8')).toBe('edited at home\n')
    expect(await readFile(join(home.cwd, 'b.txt'), 'utf8')).toBe('unstaged\n')
  })
})

describe('offers from the server that cannot call', () => {
  it('answers nothing before its records are read back, and does not lose the chat over it', async () => {
    vps.service.ready = false
    await expect(pc.service.check(work.id, { id: ids.out, dir: 'out' })).rejects.toMatchObject({ problem: 'unreachable' })
    await expect(vps.service.options(work.id)).rejects.toMatchObject({ problem: 'refused' })
    vps.service.ready = true
    await moved()
  })

  it('collects a chat of its own that is offered back', async () => {
    await moved()
    await pc.restart()
    await vps.service.move(work.id, { id: ids.in, dir: 'in' }, { ignored: [] })
    await until(async () => expect(await usable(pc)).toBe(true))
    await until(async () => expect(await state(vps)).toBe('away'))
  })

  it('leaves a chat born there alone until allowed, and says why', async () => {
    const other = await project(vps, pc, 'born-there')
    // Something is away there, so this server listens.
    await moved()
    await pc.restart()
    await vps.service.move(other.id, { id: ids.in, dir: 'in' }, { ignored: [] })
    await until(async () => expect((await vps.chat(other.id))!.teleport?.problem).toBe('notAllowed'))
    expect(await pc.chat(other.id)).toBeNull()
    await vps.service.cancel(other.id)
    expect((await vps.chat(other.id))!.teleport).toBeUndefined()
    await pc.peers.updateOutbound(ids.out, { teleport: true })
    await vps.service.move(other.id, { id: ids.in, dir: 'in' }, { ignored: [] })
    await until(async () => expect((await vps.chat(other.id))!.teleport?.state).toBe('away'))
    expect((await pc.chat(other.id))!.teleport?.state).toBe('here')
  }, 30_000)
})

describe('a receiver that died while placing', () => {
  it('finishes a half written arrival after its restart', async () => {
    await moved()
    const t = vps.transfers.list()[0]!
    const made = (await vps.chat(work.id))!
    // As the disk is when it dies between the first and the last write of the chat; the package is still there then.
    const file = join(vps.data, 'teleport', t.id)
    const hold = pc.transfers.list()[0]!
    expect(hold.phase).toBe('done')
    await vps.store.patchInPlace(work.id, () => ({ teleport: { ...made.teleport!, state: 'moving' }, teleportId: undefined }))
    await vps.transfers.update(t.id, { phase: 'placing' })
    expect(existsSync(join(file, 'record.json'))).toBe(true)
    await vps.restart()
    // Its bytes are gone here, so it cannot finish: the half copy must go, never become usable.
    await until(async () => expect(vps.transfers.get(t.id)!.phase).toBe('cancelled'))
    expect(await vps.chat(work.id)).toBeNull()
  })

  it('does not place a chat again that was already live', async () => {
    await moved()
    const t = vps.transfers.list()[0]!
    await vps.store.saveItems(work.id, [...(await vps.store.loadItems(work.id)), user('u5', 'said there')])
    await vps.transfers.update(t.id, { phase: 'placing' })
    await vps.restart()
    await until(async () => expect(['done', 'cancelled']).toContain(vps.transfers.get(t.id)!.phase))
    expect(vps.transfers.get(t.id)!.phase).toBe('done')
    expect((await vps.store.loadItems(work.id)).some((i) => i.id === 'u5')).toBe(true)
  })
})

describe('refusals', () => {
  it('moves nothing without the permission on the other server', async () => {
    await vps.peers.updateInbound(ids.in, { teleport: false })
    await expect(move()).rejects.toThrow(/does not allow/)
    expect(await usable(pc)).toBe(true)
  })

  it('moves nothing to a server without the repository', async () => {
    await git(['checkout', '--orphan', 'other'], work.there)
    const lone = await project(pc, vps, 'lone')
    const { rm } = await import('node:fs/promises')
    await rm(lone.there, { recursive: true })
    await expect(pc.service.move(lone.id, { id: ids.out, dir: 'out' }, { ignored: [] })).rejects.toThrow(/no copy of this repository/)
  })

  it('stops when the folder changes under the move', async () => {
    let done = false
    pc.fault = async (when, method) => {
      if (when === 'after' && method === 'PUT' && !done) {
        done = true
        await writeFile(join(work.folder, 'b.txt'), 'typed meanwhile\n')
      }
      return false
    }
    await move()
    await until(async () => expect(pc.progress.at(-1)).toMatchObject({ end: true, problem: 'changed' }))
    expect(await usable(pc)).toBe(true)
    expect(await vps.chat(work.id)).toBeNull()
  })

  it('shows a peer nothing but the chats it sent or was offered', async () => {
    const secret = await project(vps, pc, 'private')
    await expect(vps.owner.facts({ id: ids.in, label: 'pc' }, secret.id)).rejects.toThrow('no longer there')
    await expect(vps.owner.facts({ id: ids.in, label: 'pc' }, 'nothing')).rejects.toThrow('no longer there')
    const t = await vps.owner
      .pack({ id: ids.in, label: 'pc' }, { v: 1, id: 'x1', chatId: secret.id, haves: [], ignored: [] })
      .catch((e: Error) => e)
    expect(t).toBeInstanceOf(Error)
    expect((await vps.chat(secret.id))!.teleport).toBeUndefined()
  })

  it('tells a foreign peer nothing about a transfer', async () => {
    await vps.transfers.create({ id: 't9', kind: 'take', peer: 'someone', chatId: 'c', phase: 'receiving', prev: null })
    const me = { id: ids.in, label: 'pc' }
    expect(await vps.owner.poll(me, 't9', 0)).toBeNull()
    expect(await vps.owner.commit(me, 't9', { v: 1, sha256: '0'.repeat(64), folder: null })).toBeNull()
    expect((await vps.owner.cancel(me, 't9')).state).toBe('cancelled')
    expect(vps.transfers.get('t9')!.phase).toBe('receiving')
  })

  it('makes a commit that comes after a cancel do nothing', async () => {
    const me = { id: ids.in, label: 'pc' }
    expect((await vps.owner.cancel(me, 'late')).state).toBe('cancelled')
    expect((await vps.owner.commit(me, 'late', { v: 1, sha256: '0'.repeat(64), folder: null }))!.state).toBe('cancelled')
  })
})

describe('a lost answer', () => {
  // Every request of a whole trip out, once lost on its way and once with its answer lost, never leaves two usable copies.
  const watch = async (): Promise<() => Promise<void>> => {
    let on = true
    let both = 0
    const loop = (async () => {
      while (on) {
        // The receiver first: seen usable there, the sender must already be locked.
        const [b, a] = [await usable(vps), await usable(pc)]
        const again = await usable(vps)
        if (a && b && again && (await usable(pc))) both++
        await new Promise((r) => setTimeout(r, 2))
      }
    })()
    return async () => {
      on = false
      await loop
      expect(both).toBe(0)
    }
  }

  for (const when of ['before', 'after'] as const)
    for (const [method, route] of [
      ['PUT', '/part'],
      ['POST', '/commit']
    ] as const)
      it(`out: ${method} ${route} lost ${when}`, async () => {
        const stop = await watch()
        let lost = 0
        pc.fault = (w, m, r) => w === when && m === method && r.endsWith(route) && lost++ === 0
        await move()
        await until(async () => expect(pc.transfers.ofChat(work.id)).toBeNull())
        await stop()
        expect(lost).toBeGreaterThan(0)
        expect(Number(await usable(pc)) + Number(await usable(vps))).toBe(1)
      })

  for (const when of ['before', 'after'] as const)
    for (const [method, route] of [
      ['POST', 'pack'],
      ['GET', '/part'],
      ['POST', '/claim'],
      ['POST', '/ack']
    ] as const)
      it(`back: ${method} ${route} lost ${when}`, async () => {
        await moved()
        const stop = await watch()
        let lost = 0
        pc.fault = (w, m, r) => w === when && m === method && r.endsWith(route) && lost++ === 0
        await pc.service.bringBack(work.id, { ignored: [] })
        await until(async () => expect(pc.transfers.ofChat(work.id)).toBeNull())
        await stop()
        expect(lost).toBeGreaterThan(0)
        expect([await usable(pc), await usable(vps)]).toEqual([true, false])
      })

  it('stays locked while the other server is gone after a commit, and learns the truth later', async () => {
    let cut = false
    pc.fault = (w, m, r) => {
      if (w === 'after' && m === 'POST' && r.endsWith('/commit')) cut = true
      return cut
    }
    await move()
    await until(async () => expect(await state(pc)).toBe('unsure'))
    await until(async () => expect(await usable(vps)).toBe(true))
    expect(await usable(pc)).toBe(false)
    await pc.restart()
    expect(await usable(pc)).toBe(false)
    pc.fault = () => false
    await until(async () => expect(await state(pc)).toBe('away'))
  })

  it('may be taken back by force, and is not taken away again by a late answer', async () => {
    let cut = false
    pc.fault = (w, m, r) => {
      if (m === 'POST' && r.endsWith('/commit')) cut = true
      return cut
    }
    await move()
    await until(async () => expect(await state(pc)).toBe('unsure'))
    await pc.service.unlock(work.id)
    pc.fault = () => false
    await new Promise((r) => setTimeout(r, 100))
    expect(await usable(pc)).toBe(true)
  })

  it('unlocks a sender whose server restarted before the commit', async () => {
    let release: () => void = () => {}
    const held = new Promise<void>((r) => (release = r))
    pc.fault = async (w, m) => {
      if (w === 'before' && m === 'PUT') await held
      return false
    }
    await move()
    expect(await state(pc)).toBe('moving')
    const stopping = pc.restart()
    release()
    await stopping
    expect(await usable(pc)).toBe(true)
    expect(await vps.chat(work.id)).toBeNull()
  })

  it('cancels while sending, for good', async () => {
    let release: () => void = () => {}
    const held = new Promise<void>((r) => (release = r))
    pc.fault = async (w, m) => {
      if (w === 'after' && m === 'PUT') await held
      return false
    }
    await move()
    await until(async () => expect(vps.transfers.list()).toHaveLength(1))
    expect(await pc.service.cancel(work.id)).toBe(true)
    expect(await usable(pc)).toBe(true)
    release()
    await pc.driver.idle()
    await until(async () => expect(vps.transfers.list()[0]!.phase).toBe('cancelled'))
    expect(await vps.chat(work.id)).toBeNull()
  })

  it('drops pieces nobody finishes', async () => {
    await vps.transfers.create({ id: 't1', kind: 'take', peer: ids.in, chatId: 'c', phase: 'receiving', prev: null })
    vps.clock = 16 * 60_000
    await vps.owner.expire()
    expect(vps.transfers.get('t1')!.phase).toBe('cancelled')
  })
})
