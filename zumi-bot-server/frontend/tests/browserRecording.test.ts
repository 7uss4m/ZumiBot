import { describe, expect, it } from 'vitest'
import type { BrowserRecordMessage, BrowserStatus } from '@zumibot/shared/browser'
import type { BrowserAction, BrowserRecording, RecTarget } from '@zumibot/shared/browserRecording'
import type { VaultListItem } from '@zumibot/shared/vault'
import {
  canMake,
  createSaveQueue,
  editText,
  grabNameError,
  initialRecording,
  makeWorkflowDraft,
  pickableItems,
  pickerOptions,
  recentRecordings,
  recentStepCount,
  recordingChip,
  recordingWhen,
  reduceRecording,
  UNTITLED_RECORDING,
  removeStep,
  renameGrab,
  reviewOf,
  vaultBlocker,
  VAULT_LOCKED,
  setAsk,
  setItem,
  type RecordingView
} from '../src/state/browserRecording'

const t = (name: string, nth = 0): RecTarget => ({ role: 'textbox', name, nth })
const open: BrowserAction = { op: 'open', url: 'https://shop.test/login' }
const click: BrowserAction = { op: 'click', target: { role: 'button', name: 'Sign in', nth: 0 } }
const type = (name: string, text = 'hello'): BrowserAction => ({ op: 'type', target: t(name), text })
const fill = (item: string | null, field: 'username' | 'password' | 'number' = 'username'): BrowserAction => ({
  op: 'fill',
  target: t('Field'),
  item,
  field
})
const login = (id: string, agents: string[]): VaultListItem => ({
  id,
  updatedAt: 1,
  name: `Login ${id}`,
  agents,
  label: 'login',
  kind: 'login',
  sites: ['shop.test'],
  username: 'ada',
  hasPassword: true,
  hasCode: false,
  workflows: false
})
const card = (id: string, agents: string[]): VaultListItem => ({
  id,
  updatedAt: 1,
  name: `Card ${id}`,
  agents,
  label: 'Visa 4242',
  kind: 'card',
  holder: 'Ada',
  approved: []
})
const apiKey = (id: string, agents: string[]): VaultListItem => ({
  id,
  updatedAt: 1,
  name: `Key ${id}`,
  agents,
  label: 'key',
  kind: 'apiKey',
  env: 'KEY',
  description: '',
  hasValue: true,
  workflows: false
})

describe('reviewOf', () => {
  it('words each step and names the vault item', () => {
    const rows = reviewOf([open, fill('l1')], [login('l1', ['a'])])
    expect(rows[0]).toEqual({ action: open, text: 'Open https://shop.test/login' })
    expect(rows[1].text).toBe('Username ← vault item "Login l1" (username)')
  })
  it('says why an unmapped fill and an upload block, and never marks the others', () => {
    const steps: BrowserAction[] = [click, fill(null, 'password'), { op: 'unsupported', what: 'upload' }]
    const rows = reviewOf(steps, [])
    expect(rows[0].blocker).toBeUndefined()
    expect(rows[1].blocker).toBe('Pick a vault item')
    expect(rows[2].blocker).toBe("File uploads can't be replayed")
  })
  it('blocks a fill whose vault item no longer exists', () => {
    const rows = reviewOf([fill('gone')], [login('l1', ['a'])])
    expect(rows[0].blocker).toBe('Vault item missing')
    expect(rows[0].text).toContain('(missing)')
  })
})

describe('reviewOf with an unknown vault list (loading, locked, failed)', () => {
  it('never calls a mapped fill missing, and never words it as missing', () => {
    const rows = reviewOf([fill('l1'), fill(null, 'password')], null)
    expect(rows[0].blocker).toBeUndefined()
    expect(rows[0].text).not.toContain('(missing)')
    // The unmapped one is still a real blocker.
    expect(rows[1].blocker).toBe('Pick a vault item')
  })
  it('canMake does not compare with a list it does not have', () => {
    expect(canMake([fill('l1')], null)).toBe(true)
    expect(canMake([fill(null)], null)).toBe(false)
  })
})

describe('vaultBlocker', () => {
  it('has nothing to say once the list is known, or when no step names a vault item', () => {
    expect(vaultBlocker([fill('l1')], [login('l1', ['a'])], null)).toBeNull()
    expect(vaultBlocker([click, type('A'), fill(null)], null, VAULT_LOCKED)).toBeNull()
  })
  it('names the problem while a mapped fill cannot be checked', () => {
    expect(vaultBlocker([fill('l1')], null, VAULT_LOCKED)).toBe('Vault locked')
    expect(vaultBlocker([fill('l1')], null, 'Could not read the vault: boom')).toBe('Could not read the vault: boom')
  })
  it('says it is still reading while there is no problem yet', () => {
    expect(vaultBlocker([fill('l1')], null, null)).toBe('Reading the vault…')
  })
})

describe('canMake', () => {
  it('is true with no blocker', () => {
    expect(canMake([open, click, type('Name'), fill('l1')])).toBe(true)
    expect(canMake([])).toBe(true)
  })
  it('is false with an unmapped fill or an unsupported step', () => {
    expect(canMake([open, fill(null)])).toBe(false)
    expect(canMake([{ op: 'unsupported', what: 'upload' }])).toBe(false)
  })
  it('is false with a deleted vault item once the list is known', () => {
    expect(canMake([fill('gone')], [login('l1', ['a'])])).toBe(false)
    expect(canMake([fill('l1')], [login('l1', ['a'])])).toBe(true)
    // Without the list there is nothing to compare with.
    expect(canMake([fill('gone')])).toBe(true)
  })
})

describe('setAsk', () => {
  it('marks a type step and labels from 1', () => {
    const a = setAsk([type('A'), type('B')], 0, '')
    expect(a[0]).toMatchObject({ op: 'type', ask: 'Value 1' })
    const b = setAsk(a, 1, '')
    expect(b[1]).toMatchObject({ ask: 'Value 2' })
  })
  it('works on an open step too', () => {
    expect(setAsk([open], 0, '')[0]).toEqual({ ...open, ask: 'Value 1' })
  })
  it('keeps a typed label, trimmed and cut at the parser cap', () => {
    expect(setAsk([type('A')], 0, '  Invoice month ')[0]).toMatchObject({ ask: 'Invoice month' })
    expect((setAsk([type('A')], 0, 'x'.repeat(300))[0] as { ask: string }).ask).toHaveLength(100)
  })
  it('clears the mark with null and keeps the literal text', () => {
    const marked = setAsk([type('A', 'May')], 0, 'Month')
    const cleared = setAsk(marked, 0, null)
    expect(cleared[0]).toEqual(type('A', 'May'))
    expect('ask' in cleared[0]).toBe(false)
  })
  it('is a no-op on a click and on the other kinds', () => {
    const steps = [click, fill('l1'), { op: 'reload' } as BrowserAction]
    for (let i = 0; i < steps.length; i++) expect(setAsk(steps, i, 'x')).toBe(steps)
    expect(setAsk(steps, 9, 'x')).toBe(steps)
  })
  it('never reuses a label another step holds, so removing one then asking does not collide', () => {
    let s = setAsk([type('A'), type('B'), type('C')], 0, '')
    s = setAsk(s, 1, '')
    s = removeStep(s, 0)
    s = setAsk(s, 1, '')
    expect(s.map((x) => (x as { ask?: string }).ask)).toEqual(['Value 2', 'Value 3'])
  })
  it('refuses a label another step already uses', () => {
    const s = setAsk([type('A'), type('B')], 0, 'Month')
    expect(setAsk(s, 1, 'Month')).toBe(s)
    // Its own label is fine.
    expect(setAsk(s, 0, 'Month')[0]).toMatchObject({ ask: 'Month' })
  })
  it('does not mutate its input', () => {
    const steps = [type('A')]
    setAsk(steps, 0, 'x')
    expect(steps[0]).toEqual(type('A'))
  })
})

describe('setItem', () => {
  it('maps a fill to a vault item and keeps its field', () => {
    const out = setItem([fill(null, 'password')], 0, 'l1')
    expect(out[0]).toEqual({ ...fill('l1', 'password') })
    expect(canMake(out)).toBe(true)
  })
  it('is a no-op on anything but a fill', () => {
    const steps = [click, type('A')]
    expect(setItem(steps, 0, 'l1')).toBe(steps)
    expect(setItem(steps, 1, 'l1')).toBe(steps)
  })
  it('an empty id un-maps the fill', () => {
    expect(setItem([fill('l1')], 0, '')[0]).toMatchObject({ item: null })
  })
})

describe('removeStep and editText', () => {
  it('removes one step and leaves the rest in order', () => {
    expect(removeStep([open, click, type('A')], 1)).toEqual([open, type('A')])
    const steps = [open]
    expect(removeStep(steps, 4)).toBe(steps)
  })
  it('edits the text of a type step only', () => {
    expect(editText([type('A', 'old')], 0, 'new')[0]).toMatchObject({ text: 'new' })
    const steps = [click, fill('l1'), open]
    for (let i = 0; i < steps.length; i++) expect(editText(steps, i, 'x')).toBe(steps)
  })
  it('keeps the ask label when the text changes', () => {
    const marked = setAsk([type('A', 'old')], 0, 'Month')
    expect(editText(marked, 0, 'new')[0]).toMatchObject({ text: 'new', ask: 'Month' })
  })
  it('cuts a text past the parser cap', () => {
    expect((editText([type('A')], 0, 'x'.repeat(30_000))[0] as { text: string }).text).toHaveLength(20_000)
  })
})

describe('grab names', () => {
  const grab = (name: string): BrowserAction => ({ op: 'grab', target: { role: 'text', name: 'Total', nth: 0 }, name })
  it('renames a grab to a valid, unused name', () => {
    expect(renameGrab([grab('grab1')], 0, 'total')[0]).toMatchObject({ name: 'total' })
  })
  it('refuses a bad or duplicate name and says why', () => {
    const steps = [grab('total'), grab('grab2')]
    expect(grabNameError(steps, 1, 'Total')).toMatch(/lowercase/i)
    expect(grabNameError(steps, 1, '1abc')).toMatch(/lowercase/i)
    expect(grabNameError(steps, 1, '')).toMatch(/lowercase/i)
    expect(grabNameError(steps, 1, 'total')).toMatch(/already/i)
    expect(grabNameError(steps, 0, 'total')).toBeNull()
    expect(renameGrab(steps, 1, 'total')).toBe(steps)
    expect(renameGrab(steps, 1, 'Bad Name')).toBe(steps)
  })
  it('is a no-op on a step that is not a grab', () => {
    const steps = [click]
    expect(renameGrab(steps, 0, 'total')).toBe(steps)
  })
})

describe('pickableItems', () => {
  const items = [login('l1', ['a']), login('l2', ['b']), card('c1', ['a']), apiKey('k1', ['a'])]
  it('lists granted items whose kind has the field', () => {
    expect(pickableItems('username', items, 'a').map((i) => i.id)).toEqual(['l1'])
    expect(pickableItems('number', items, 'a').map((i) => i.id)).toEqual(['c1'])
    expect(pickableItems('password', items, 'b').map((i) => i.id)).toEqual(['l2'])
  })
  it('lists nothing for an agent with no grant, and never an API key', () => {
    expect(pickableItems('username', items, 'zz')).toEqual([])
    expect(pickableItems('username', [apiKey('k1', ['a'])], 'a')).toEqual([])
  })
  it('keeps the chosen item in the picker even when no longer granted', () => {
    const options = pickerOptions('username', 'l2', items, 'a')
    expect(options.map((o) => [o.id, o.stale])).toEqual([
      ['l1', false],
      ['l2', true]
    ])
    expect(pickerOptions('username', null, items, 'a').map((o) => o.id)).toEqual(['l1'])
    // A deleted item is not offered; the row says it is missing.
    expect(pickerOptions('username', 'gone', items, 'a').map((o) => o.id)).toEqual(['l1'])
  })
})

describe('makeWorkflowDraft', () => {
  it('is the exact text Zumi Bot expects', () => {
    expect(makeWorkflowDraft('Shop · 2026-11-29', 'rec-1')).toBe(
      'Make a workflow from my browser recording "Shop · 2026-11-29" (recording rec-1).'
    )
  })
})

describe('createSaveQueue', () => {
  const gate = () => {
    let release: () => void = () => {}
    const promise = new Promise<void>((r) => (release = r))
    return { promise, release }
  }
  it('saves one at a time and only the newest of those that waited', async () => {
    const saved: string[] = []
    const g = gate()
    let first = true
    const q = createSaveQueue<string>(async (v) => {
      saved.push(v)
      if (first) {
        first = false
        await g.promise
      }
    })
    q.push('a')
    q.push('b')
    q.push('c')
    g.release()
    await q.flush()
    expect(saved).toEqual(['a', 'c'])
  })
  it('flush resolves at once when idle, and after the last save otherwise', async () => {
    const saved: string[] = []
    const q = createSaveQueue<string>(async (v) => void saved.push(v))
    await q.flush()
    q.push('x')
    await q.flush()
    expect(saved).toEqual(['x'])
  })
  it('a failed save is reported and the next one still runs', async () => {
    const errors: string[] = []
    const saved: string[] = []
    const q = createSaveQueue<string>(
      async (v) => {
        if (v === 'bad') throw new Error('nope')
        saved.push(v)
      },
      (e) => errors.push((e as Error).message)
    )
    q.push('bad')
    await q.flush()
    q.push('good')
    await q.flush()
    expect(errors).toEqual(['nope'])
    expect(saved).toEqual(['good'])
  })
})

const ready: BrowserStatus = {
  agent: 'a',
  profileId: 'p',
  state: 'ready',
  generation: 'g1',
  tabs: [{ id: 't1', title: 'T', url: 'https://x.test' }],
  activeTabId: 't1',
  control: 'you',
  error: null
} as unknown as BrowserStatus
const msg = (m: Partial<BrowserRecordMessage> & Pick<BrowserRecordMessage, 'state'>): BrowserRecordMessage => ({
  type: 'recording',
  watchId: 1,
  steps: [],
  ...m
})
const run = (events: Parameters<typeof reduceRecording>[1][], from: RecordingView = initialRecording): RecordingView =>
  events.reduce(reduceRecording, from)

describe('reduceRecording', () => {
  it('starts as nothing', () => {
    expect(initialRecording).toMatchObject({ on: false, pending: false, steps: [], review: null, ended: null })
  })
  it('on messages carry the whole list and the grab flag', () => {
    const s = run([{ type: 'pending' }, { type: 'message', message: msg({ state: 'on', steps: [open], grab: true }) }])
    expect(s).toMatchObject({ on: true, pending: false, steps: [open], grab: true })
    const next = run([{ type: 'message', message: msg({ state: 'on', steps: [open, click], grab: false }) }], s)
    expect(next).toMatchObject({ steps: [open, click], grab: false })
  })
  it('off ends the recording, keeps the steps and says why', () => {
    const s = run([
      { type: 'pending' },
      { type: 'message', message: msg({ state: 'on', steps: [open] }) },
      { type: 'message', message: msg({ state: 'off', steps: [open, click], reason: 'control' }) }
    ])
    expect(s).toMatchObject({ on: false, grab: false, steps: [open, click], ended: 'control' })
  })
  it('saved opens the review on its recording id, and its steps', () => {
    const s = run([
      { type: 'message', message: msg({ state: 'off', steps: [open], reason: 'stopped' }) },
      { type: 'message', message: msg({ state: 'saved', steps: [open], recordingId: 'r1' }) }
    ])
    expect(s.review).toEqual({ id: 'r1', steps: [open] })
  })
  it('a stale saved from the last recording opens its review, and does not stop the new one', () => {
    const s = run([
      { type: 'pending' },
      { type: 'message', message: msg({ state: 'on', steps: [open] }) },
      { type: 'message', message: msg({ state: 'saved', steps: [click], recordingId: 'old' }) }
    ])
    expect(s).toMatchObject({ on: true, steps: [open], review: { id: 'old', steps: [click] } })
    const done = run(
      [
        { type: 'message', message: msg({ state: 'off', steps: [open, click], reason: 'stopped' }) },
        { type: 'message', message: msg({ state: 'saved', steps: [open, click], recordingId: 'new' }) }
      ],
      s
    )
    expect(done.review).toEqual({ id: 'new', steps: [open, click] })
  })
  it('a saved with no id is ignored', () => {
    expect(run([{ type: 'message', message: msg({ state: 'saved', steps: [open] }) }]).review).toBeNull()
  })
  it('control lost in a status ends the recording even with no off message', () => {
    const on = run([{ type: 'pending' }, { type: 'message', message: msg({ state: 'on', steps: [open] }) }])
    const lost = run([{ type: 'status', status: { ...ready, control: 'other' } }], on)
    expect(lost).toMatchObject({ on: false, grab: false, steps: [open], ended: 'lost' })
    expect(run([{ type: 'status', status: { ...ready, control: 'agent' } }], on).on).toBe(false)
    expect(run([{ type: 'status', status: { ...ready, state: 'stopped' } as BrowserStatus }], on).on).toBe(false)
  })
  it('a status that still says you leaves it on', () => {
    const on = run([{ type: 'message', message: msg({ state: 'on' }) }], { ...initialRecording, pending: true })
    expect(run([{ type: 'status', status: ready }], on).on).toBe(true)
  })
  it('a dropped socket ends it too', () => {
    const on = run([{ type: 'pending' }, { type: 'message', message: msg({ state: 'on', steps: [open] }) }])
    expect(run([{ type: 'status', status: null }], on)).toMatchObject({ on: false, ended: 'lost', steps: [open] })
    expect(run([{ type: 'lost' }], on)).toMatchObject({ on: false, ended: 'lost' })
  })
  it('a late on message after the loss does not bring Recording back', () => {
    const lost = run([
      { type: 'pending' },
      { type: 'message', message: msg({ state: 'on', steps: [open] }) },
      { type: 'status', status: { ...ready, control: 'other' } },
      { type: 'message', message: msg({ state: 'on', steps: [open, click] }) }
    ])
    expect(lost.on).toBe(false)
    expect(lost.steps).toEqual([open])
  })
  it('the real off after a loss still gives the true reason and the final steps', () => {
    const s = run([
      { type: 'pending' },
      { type: 'message', message: msg({ state: 'on', steps: [open] }) },
      { type: 'status', status: { ...ready, control: 'other' } },
      { type: 'message', message: msg({ state: 'off', steps: [open, click], reason: 'control' }) }
    ])
    expect(s).toMatchObject({ on: false, ended: 'control', steps: [open, click] })
  })
  it('pending clears when the start fails', () => {
    const s = run([{ type: 'pending' }, { type: 'failed' }])
    expect(s).toMatchObject({ pending: false, on: false })
  })
  it('a new start clears the previous ending but keeps an open review', () => {
    const s = run([{ type: 'pending' }], { ...initialRecording, ended: 'stopped', steps: [click], review: { id: 'r1', steps: [click] } })
    expect(s).toMatchObject({ pending: true, ended: null, steps: [] })
    expect(s.review).toEqual({ id: 'r1', steps: [click] })
  })
  it('edits replace the review steps; closing the review forgets the ended list', () => {
    const base = run([{ type: 'message', message: msg({ state: 'saved', steps: [open, click], recordingId: 'r1' }) }])
    const edited = run([{ type: 'edit', steps: [open] }], base)
    expect(edited.review).toEqual({ id: 'r1', steps: [open] })
    const closed = run([{ type: 'closeReview' }], { ...edited, ended: 'stopped', steps: [open, click] })
    expect(closed).toMatchObject({ review: null, ended: null, steps: [] })
  })
  it('an edit with no review open changes nothing', () => {
    expect(run([{ type: 'edit', steps: [open] }])).toBe(initialRecording)
  })
  it('open shows a stored recording in the review and clears an ended list', () => {
    const lost = { ...initialRecording, ended: 'lost' as const, steps: [open] }
    const s = run([{ type: 'open', id: 'r9', steps: [open, click] }], lost)
    expect(s).toMatchObject({ review: { id: 'r9', steps: [open, click] }, ended: null, steps: [], on: false })
    // Another one replaces it.
    expect(run([{ type: 'open', id: 'r8', steps: [click] }], s).review).toEqual({ id: 'r8', steps: [click] })
  })
  it('open never replaces a live or starting recording', () => {
    const on = run([{ type: 'pending' }, { type: 'message', message: msg({ state: 'on', steps: [open] }) }])
    expect(run([{ type: 'open', id: 'r9', steps: [click] }], on)).toBe(on)
    const pending = run([{ type: 'pending' }])
    expect(run([{ type: 'open', id: 'r9', steps: [click] }], pending)).toBe(pending)
  })
  it('reset (the panel closed or another agent) goes back to nothing', () => {
    const s = run([{ type: 'message', message: msg({ state: 'on', steps: [open] }) }], { ...initialRecording, pending: true })
    expect(run([{ type: 'reset' }], s)).toEqual(initialRecording)
  })
})

describe('recordingChip', () => {
  it('counts the steps, one or many', () => {
    expect(recordingChip(0)).toBe('Recording · 0 steps')
    expect(recordingChip(1)).toBe('Recording · 1 step')
    expect(recordingChip(12)).toBe('Recording · 12 steps')
  })
})

describe('recent recordings', () => {
  const now = new Date(2026, 10, 30, 15, 0).getTime()
  const rec = (id: string, agent: string, createdAt: number, title = id, steps: BrowserAction[] = [open]): BrowserRecording => ({
    id,
    agent,
    createdAt,
    title,
    startUrl: 'https://shop.test/',
    steps
  })
  it('lists only this agent, newest first, with the step count', () => {
    const list = [
      rec('a', 'buyer', now - 3 * 86_400_000),
      rec('b', 'other', now - 1000),
      rec('c', 'buyer', now - 60_000, 'Order', [open, click])
    ]
    const out = recentRecordings(list, 'buyer', now)
    expect(out.map((r) => r.id)).toEqual(['c', 'a'])
    expect(out[0]).toMatchObject({ title: 'Order', steps: 2 })
  })
  it('names a blank title', () => {
    expect(recentRecordings([rec('a', 'x', now, '  ')], 'x', now)[0].title).toBe(UNTITLED_RECORDING)
  })
  it('is empty for an agent with none', () => {
    expect(recentRecordings([rec('a', 'x', now)], 'y', now)).toEqual([])
  })
  it('says today and yesterday with the time, older days by date, another year with the year', () => {
    expect(recordingWhen(new Date(2026, 10, 30, 9, 5).getTime(), now)).toMatch(/^Today /)
    expect(recordingWhen(new Date(2026, 10, 29, 23, 59).getTime(), now)).toMatch(/^Yesterday /)
    const older = recordingWhen(new Date(2026, 10, 20, 12).getTime(), now)
    expect(older).toMatch(/20/)
    expect(older).not.toMatch(/2026/)
    expect(recordingWhen(new Date(2025, 10, 20, 12).getTime(), now)).toMatch(/2025/)
  })
  it('counts steps, one or many', () => {
    expect(recentStepCount(1)).toBe('1 step')
    expect(recentStepCount(3)).toBe('3 steps')
  })
})
