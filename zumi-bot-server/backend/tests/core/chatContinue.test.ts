import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { continueChat } from '../../src/core/chat/chatContinue'
import { ChatStore } from '../../src/core/store/chatStore'
import type { ChatWorktree } from '@zumibot/shared/types'

let dir: string
let store: ChatStore
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'continue-'))
  store = new ChatStore(join(dir, 'data'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const deps = (fixed: string | null = null) => ({ store, builtInCwd: () => fixed, now: () => 42 })
const wt = { root: '/repo-x', folder: '/repo', branch: 'zumibot/x' } as unknown as ChatWorktree

describe('continueChat', () => {
  it('makes a single chat with the agent in the same folder and worktree, with the handoff', async () => {
    const src = await store.create('coder', '/repo-x', { title: 'Build', worktree: wt })
    const meta = await continueChat(deps(), src.id, 'designer', 'Design', 'where we are')
    expect(meta).toMatchObject({ agentName: 'designer', cwd: '/repo-x', title: 'Design', worktree: wt, sessionId: null })
    expect(meta.handoff).toEqual({ text: 'where we are', from: { chatId: src.id, title: 'Build' }, at: 42 })
    expect(await store.loadItems(meta.id)).toEqual([])
  })

  it('starts over with no handoff, and names an untitled source "Chat"', async () => {
    const src = await store.create('coder', '/w')
    expect((await continueChat(deps(), src.id, 'coder', 'Again', null)).handoff).toBeUndefined()
    expect((await continueChat(deps(), src.id, 'coder', 'Again', 'n')).handoff?.from.title).toBe('Chat')
  })

  it("puts an agent bound to its own folder there, without the chat's worktree", async () => {
    const src = await store.create('coder', '/repo-x', { worktree: wt })
    const meta = await continueChat(deps('/agents'), src.id, 'zumi-bot', 'Z', null)
    expect(meta.cwd).toBe('/agents')
    expect(meta.worktree).toBeUndefined()
  })

  it('marks a Continue on Codex chat to run on Codex', async () => {
    const src = await store.create('coder', '/w')
    expect((await continueChat(deps(), src.id, 'coder', 'C', 'n', 'codex')).engine).toBe('codex')
    expect((await continueChat(deps(), src.id, 'coder', 'C', 'n')).engine).toBeUndefined()
  })

  it('refuses a room and a missing chat', async () => {
    const room = await store.createGroup(['a'], '/w')
    await expect(continueChat(deps(), room.id, 'a', 'x', null)).rejects.toThrow('Not a single chat')
    await expect(continueChat(deps(), 'nope', 'a', 'x', null)).rejects.toThrow('Chat not found: nope')
  })
})
