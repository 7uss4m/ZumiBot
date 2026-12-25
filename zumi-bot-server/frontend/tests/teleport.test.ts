import { describe, expect, it } from 'vitest'
import type { CheckKind, TeleportCheck, TeleportMark, TeleportTarget } from '@zumibot/shared/teleport'
import type { ChatMeta } from '@zumibot/shared/types'
import {
  awayLabel,
  cameFrom,
  canMove,
  checkSentences,
  endError,
  firstTarget,
  moveLabel,
  offerLine,
  readyText,
  teleportBar,
  teleportMode,
  withProgress
} from '../src/state/teleport'

const mark = (state: TeleportMark['state'], more: Partial<TeleportMark> = {}): TeleportMark => ({
  state,
  id: 't',
  peer: { id: 'p', label: 'vps', url: 'https://vps.example', dir: 'out' },
  at: 1,
  ...more
})
const inPeer = { id: 'p', label: 'pc', url: null, dir: 'in' as const }
const chat = (teleport?: TeleportMark, more: Partial<ChatMeta> = {}): ChatMeta =>
  ({ id: 'c1', agentName: 'a', title: 't', ...(teleport ? { teleport } : {}), ...more }) as ChatMeta
const check = (more: Partial<TeleportCheck> = {}): TeleportCheck => ({
  blocks: [],
  warnings: [],
  folder: null,
  bytes: 2048,
  ignored: [],
  more: false,
  ...more
})

describe('the check', () => {
  const kinds: CheckKind[] = [
    'noRepo',
    'newerThere',
    'runningThere',
    'version',
    'disk',
    'noAgent',
    'agentBroken',
    'noCli',
    'signedOut',
    'program',
    'vaultItem',
    'mcpServer',
    'skill',
    'modules',
    'lfs',
    'submodule',
    'nestedRepo',
    'history',
    'filesStay',
    'processes'
  ]
  it('has a sentence for every kind, also without a name', () => {
    for (const kind of kinds) {
      const [line] = checkSentences([{ kind }], 'this server')
      expect(line.text, kind).toMatch(/^[A-Z].*\.$/)
      expect(line.text, kind).not.toContain('undefined')
    }
  })

  it('joins the names of one kind into one line', () => {
    expect(
      checkSentences([{ kind: 'program', name: 'pnpm' }, { kind: 'lfs' }, { kind: 'program', name: 'uv' }], 'vps').map((l) => l.text)
    ).toEqual(['Not installed on vps: pnpm, uv.', 'Git LFS files do not travel. Only their pointers do.'])
  })

  it('moves only past a finished check with nothing in the way', () => {
    expect(canMove({ state: 'checking' })).toBe(false)
    expect(canMove({ state: 'failed', error: 'x' })).toBe(false)
    expect(canMove({ state: 'done', check: check({ blocks: [{ kind: 'noRepo' }] }) })).toBe(false)
    expect(canMove({ state: 'done', check: check({ warnings: [{ kind: 'modules' }] }) })).toBe(true)
  })

  it('says when the other server does the work', () => {
    expect(moveLabel('move', false, true)).toBe('Move when it is online')
    expect(moveLabel('move', false, false)).toBe('Move')
    expect(moveLabel('back', false, false)).toBe('Bring back')
    expect(readyText(check({ pending: true }), 'pc')).toContain('pc collects the chat itself')
    expect(readyText(check(), 'vps')).toBe('Ready to move, about 2 KB.')
  })
})

describe('the first server', () => {
  const t = (id: string, state: TeleportTarget['state'] = 'ok'): TeleportTarget => ({ id, label: id, dir: 'out', state })
  it('is where the chat came from, else one that answers', () => {
    expect(firstTarget([t('a'), t('p')], mark('here'))?.id).toBe('p')
    expect(firstTarget([t('a', 'unreachable'), t('b')], undefined)?.id).toBe('b')
    expect(firstTarget([t('a', 'unreachable')], undefined)?.id).toBe('a')
    expect(firstTarget([], undefined)).toBeNull()
  })
})

describe('the bar', () => {
  it('is only for a chat that cannot be used here', () => {
    expect(teleportBar(chat(), undefined)).toBeNull()
    expect(teleportBar(chat(mark('here')), undefined)).toBeNull()
    expect(teleportBar(chat(mark('offered')), undefined)).toBeNull()
  })

  it('offers the way there and back for an away chat', () => {
    expect(teleportBar(chat(mark('away')), undefined)).toEqual({
      text: 'This chat is on vps.',
      href: 'https://vps.example/chat/c1',
      bringBack: true,
      cancel: false,
      unlock: true
    })
  })

  it('links only to an http address', () => {
    for (const url of [null, 'javascript:alert(1)', 'nonsense'])
      expect(teleportBar(chat(mark('away', { peer: { ...mark('away').peer, url } })), undefined)?.href).toBeNull()
  })

  it('sends the user to the other server when only that one can fetch it', () => {
    const bar = teleportBar(chat(mark('away', { peer: inPeer })), undefined)
    expect(bar).toMatchObject({ bringBack: false, unlock: true })
    expect(bar?.text).toContain('open it there')
  })

  it('shows the step, and Cancel only while it still can', () => {
    const moving = chat(mark('moving'))
    expect(teleportBar(moving, undefined)).toMatchObject({ progress: null, cancel: true })
    expect(teleportBar(moving, { chatId: 'c1', step: 'sending', done: 1, total: 4 })).toMatchObject({ progress: 0.25, cancel: true })
    expect(teleportBar(moving, { chatId: 'c1', step: 'placing' })).toMatchObject({ progress: null, cancel: false })
    expect(teleportBar(chat(mark('away')), { chatId: 'c1', step: 'receiving', done: 0, total: 0 })).toMatchObject({
      text: 'Receiving from vps…',
      progress: null,
      cancel: true
    })
  })

  it('lets a chat that hangs on a lost answer be unlocked', () => {
    expect(teleportBar(chat(mark('unsure')), undefined)).toMatchObject({ unlock: true, cancel: false, bringBack: false })
  })
})

describe('marks and menu', () => {
  it('names the other server where it matters', () => {
    expect(awayLabel(mark('away'))).toEqual({ label: 'vps', title: 'On vps' })
    expect(awayLabel(mark('here'))).toBeNull()
    expect(cameFrom(mark('here'))).toBe('from vps')
    expect(cameFrom(mark('away'))).toBeNull()
    expect(offerLine(mark('offered', { peer: inPeer }))).toEqual({ text: 'Moves to pc when it is online', problem: false })
    expect(offerLine(mark('offered', { peer: inPeer, problem: 'noRepo' }))).toMatchObject({ problem: true })
  })

  it('offers what can be done now', () => {
    expect(teleportMode(chat())).toBe('move')
    expect(teleportMode(chat(mark('here')))).toBe('move')
    expect(teleportMode(chat(mark('away')))).toBe('back')
    expect(teleportMode(chat(mark('away', { peer: inPeer })))).toBeNull()
    expect(teleportMode(chat(mark('moving')))).toBeNull()
    expect(teleportMode(chat(mark('offered')))).toBeNull()
    expect(teleportMode(chat(undefined, { agentName: 'zumi-bot' }))).toBeNull()
    expect(teleportMode(chat(undefined, { group: { members: [], role: '' } as never }))).toBeNull()
  })
})

describe('progress', () => {
  it('keeps the last step of each chat until it ends', () => {
    const one = withProgress({}, { chatId: 'a', step: 'packing' })
    const two = withProgress(one, { chatId: 'b', step: 'placing' })
    expect(withProgress(two, { chatId: 'a', end: true })).toEqual({ b: { chatId: 'b', step: 'placing' } })
    expect(withProgress(one, { chatId: 'x', end: true })).toBe(one)
  })

  it('speaks of a failure, not of a cancel', () => {
    expect(endError({ chatId: 'a', end: true })).toBeNull()
    expect(endError({ chatId: 'a', end: true, problem: 'cancelled' })).toBeNull()
    expect(endError({ chatId: 'a', end: true, problem: 'disk' })).toContain('disk')
  })
})
