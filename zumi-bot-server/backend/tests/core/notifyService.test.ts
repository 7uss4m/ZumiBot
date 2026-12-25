import { describe, expect, it } from 'vitest'
import {
  DEFAULT_CHANNEL_TOGGLES,
  DEFAULT_TOGGLES,
  channelNotifyText,
  type ChannelNotifyToggles,
  type NotifyPayload,
  type NotifyToggles
} from '@zumibot/shared/notify'
import type { Reminder } from '@zumibot/shared/reminders'
import type { Routine, RoutineTarget } from '@zumibot/shared/routines'
import type { ChatMeta, ChatPush, ServerMode } from '@zumibot/shared/types'
import type { DeviceRecord, NotifyStore } from '../../src/core/notify/notifyStore'
import { Presence, type PresenceReport } from '../../src/core/notify/presence'
import type { PushOutcome } from '../../src/core/notify/pushSender'
import {
  NotifyService,
  type NotifyEvent,
  type NotifyShiftReport,
  type NotifyTarget,
  type QuietSources
} from '../../src/core/notify/notifyService'
import type { QuietChat } from '../../src/core/notify/quietSummary'

const OFF: NotifyToggles = {
  waiting: false,
  replied: false,
  error: false,
  routineFailed: false,
  nightShift: false,
  reminders: false,
  twinReport: false
}

const pushDev = (id: string, o: { toggles?: NotifyToggles; sessionKey?: string; paused?: boolean; label?: string } = {}): DeviceRecord => ({
  id,
  channel: 'push',
  label: o.label ?? 'Phone',
  toggles: o.toggles ?? DEFAULT_TOGGLES,
  createdAt: 1,
  lastSeenAt: 1,
  push: { endpoint: `https://push.example/${id}`, p256dh: 'P', auth: 'A', sessionKey: o.sessionKey ?? 'k1', paused: o.paused ?? false }
})

const deskDev = (id: string, toggles: NotifyToggles = DEFAULT_TOGGLES): DeviceRecord => ({
  id,
  channel: 'desktop',
  label: 'ZumiBot desktop',
  toggles,
  createdAt: 1,
  lastSeenAt: 1
})

class FakeStore {
  vapidCalls = 0
  failDevices = false
  failGet = false
  constructor(public list: DeviceRecord[]) {}
  async devices() {
    if (this.failDevices) throw new Error('disk on fire')
    return this.list.map((d) => structuredClone(d))
  }
  async get(id: string) {
    if (this.failGet) throw new Error('disk on fire')
    const d = this.list.find((x) => x.id === id)
    return d ? structuredClone(d) : null
  }
  async patch(id: string, fn: (r: DeviceRecord) => DeviceRecord) {
    const i = this.list.findIndex((x) => x.id === id)
    if (i < 0) return null
    this.list[i] = { ...fn(structuredClone(this.list[i])), id }
    return this.list[i]
  }
  async vapid() {
    this.vapidCalls++
    return { publicKey: 'PUB', privateKey: 'PRIV' }
  }
}

const chat = (id: string, title: string, agentName: string): ChatMeta =>
  ({ id, title, agentName, sessionId: null, cwd: '/', createdAt: 1, updatedAt: 1, inFlight: false }) as ChatMeta

const routine = (id: string, name: string, target: RoutineTarget): Routine => ({
  id,
  name,
  target,
  enabled: true,
  timeZone: 'UTC',
  trigger: { kind: 'manual' },
  prompt: 'x',
  nextRunAt: null,
  createdAt: 1,
  updatedAt: 1
})

interface Opts {
  mode?: ServerMode
  devices?: DeviceRecord[]
  routines?: Record<string, Routine>
  routineOfChat?: Record<string, string>
  valid?: (key: string) => boolean
  outcome?: (store: FakeStore) => { outcome: PushOutcome; status: number | null }
  // The session check resolves a macrotask later, after anything that settles in microtasks.
  slowValid?: boolean
  sendThrows?: boolean
  chatsThrow?: boolean
  targets?: NotifyTarget[]
  inShift?: (chatId: string) => boolean
  quietNow?: () => Promise<{ start: number; end: number } | null>
  quiet?: QuietSources
}

function harness(o: Opts = {}) {
  let t = 1000
  const timers: { fn: () => void; at: number; cleared: boolean }[] = []
  const store = new FakeStore(o.devices ?? [pushDev('p1')])
  const chats = new Map<string, ChatMeta>([
    ['c1', chat('c1', 'Fix login', 'news')],
    ['c2', chat('c2', 'Other', 'writer')]
  ])
  const sent: { endpoint: string; payload: NotifyPayload; subject: string }[] = []
  const shown: { connId: string; e: NotifyEvent }[] = []
  const broadcasts: NotifyEvent[] = []
  const logs: string[] = []
  let svc!: NotifyService
  const presence = new Presence({
    now: () => t,
    setTimer: (fn, ms) => {
      const e = { fn, at: t + ms, cleared: false }
      timers.push(e)
      return {
        clear: () => {
          e.cleared = true
        }
      }
    },
    onStarted: (c) => svc.started(c),
    onStopped: (c) => svc.stopped(c),
    onOpened: () => {}
  })
  svc = new NotifyService({
    store: store as unknown as NotifyStore,
    presence,
    mode: o.mode ?? 'vps',
    subject: () => 'https://bot.example',
    chats: {
      get: async (id) => {
        if (o.chatsThrow) throw new Error('boom')
        return chats.get(id) ?? null
      }
    },
    routines: { get: async (id) => o.routines?.[id] ?? null },
    routineOfChat: (id) => o.routineOfChat?.[id] ?? null,
    sessionValid: async (k) => {
      if (o.slowValid) await new Promise((r) => setTimeout(r, 0))
      return o.valid ? o.valid(k) : true
    },
    sendTo: (connId, e) => {
      shown.push({ connId, e })
      return true
    },
    broadcast: (e) => broadcasts.push(e),
    send: async (x) => {
      if (o.sendThrows) throw new Error(`fetch ${x.target.endpoint}`)
      sent.push({ endpoint: x.target.endpoint, payload: x.payload, subject: x.subject })
      return o.outcome ? o.outcome(store) : { outcome: 'sent', status: 201 }
    },
    now: () => t,
    log: (l) => logs.push(l),
    targets: () => o.targets ?? [],
    ...(o.inShift ? { inShift: o.inShift } : {}),
    ...(o.quietNow ? { quietNow: o.quietNow } : {}),
    ...(o.quiet ? { quiet: o.quiet } : {})
  })
  const report = (deviceId: string, chatId: string | null, looking: boolean, inputAgoMs = 0): PresenceReport => ({
    deviceId,
    chatId,
    looking,
    inputAgoMs
  })
  return {
    svc,
    presence,
    store,
    chats,
    sent,
    shown,
    broadcasts,
    logs,
    report,
    now: () => t,
    setNow: (n: number) => {
      t = n
    },
    advance: (ms: number) => {
      t += ms
      for (const e of timers.filter((x) => !x.cleared && x.at <= t)) {
        e.cleared = true
        e.fn()
      }
    },
    kinds: () => sent.map((s) => s.payload.kind)
  }
}

// Every push and store call in the fakes settles in microtasks; one macrotask drains them.
const flush = async () => {
  for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0))
}

const approvals = (chatId: string, pending: number, agent?: string): ChatPush =>
  ({ chatId, kind: 'approvals', pending, ...(agent ? { agent } : {}) }) as ChatPush

describe('NotifyService: waiting', () => {
  it('pushes to each push device whose waiting toggle is on', async () => {
    const h = harness({ devices: [pushDev('p1'), pushDev('p2', { toggles: { ...DEFAULT_TOGGLES, waiting: false } })] })
    h.svc.chatPush(approvals('c1', 1, 'news'))
    await flush()
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0].endpoint).toBe('https://push.example/p1')
    expect(h.sent[0].subject).toBe('https://bot.example')
    expect(h.sent[0].payload).toEqual({
      v: 1,
      kind: 'waiting',
      tag: 'chat:c1:waiting',
      chatId: 'c1',
      title: 'Fix login',
      agent: 'news',
      at: 1000
    })
  })

  it('pushes again on a rise, not on a fall', async () => {
    const h = harness()
    h.svc.chatPush(approvals('c1', 1, 'news'))
    await flush()
    h.svc.chatPush(approvals('c1', 2, 'news'))
    await flush()
    expect(h.kinds()).toEqual(['waiting', 'waiting'])
    h.svc.chatPush(approvals('c1', 1, 'news'))
    await flush()
    expect(h.sent).toHaveLength(2)
    expect(h.broadcasts).toEqual([])
  })

  it('an asked chat never raises a waiting push, while the root chat still does', async () => {
    const h = harness()
    h.svc.chatPush({ chatId: 'b', kind: 'approvals', pending: 1, agent: 'b', asked: true })
    await flush()
    expect(h.sent).toEqual([])
    expect(h.svc.state().pending).toEqual({})
    h.svc.chatPush({ chatId: 'c1', kind: 'approvals', pending: 1, agent: 'news' })
    await flush()
    expect(h.kinds()).toEqual(['waiting'])
  })

  it('ignores every other chat push', async () => {
    const h = harness()
    h.svc.chatPush({ chatId: 'c1', kind: 'delta', text: 'secret reply text' })
    await flush()
    expect(h.sent).toEqual([])
    expect(h.svc.state().pending).toEqual({})
  })

  it('a fall to 0 broadcasts notify:clear for waiting only', async () => {
    const h = harness()
    h.svc.chatPush(approvals('c1', 2, 'news'))
    h.svc.chatPush(approvals('c1', 0))
    await flush()
    expect(h.broadcasts).toEqual([{ event: 'notify:clear', payload: { chatId: 'c1', waitingOnly: true } }])
  })

  it('an approval answered before the push is built sends nothing', async () => {
    const h = harness()
    h.svc.chatPush(approvals('c1', 1, 'news'))
    h.svc.chatPush(approvals('c1', 0))
    await flush()
    expect(h.sent).toEqual([])
  })

  it('without an agent on the push, falls back to the chat agent', async () => {
    const h = harness()
    h.svc.chatPush(approvals('c1', 1))
    await flush()
    expect(h.sent[0].payload.agent).toBe('news')
  })

  it("an empty chat title uses the agent's name as the UI shows it", async () => {
    const h = harness()
    h.chats.set('c1', chat('c1', '', 'work-assistant'))
    h.svc.chatPush(approvals('c1', 1, 'work-assistant'))
    await flush()
    expect(h.sent[0].payload.title).toBe('Work Assistant')
    // The handle stays on the payload: the text builder and the room merge compare handles.
    expect(h.sent[0].payload.agent).toBe('work-assistant')
  })
})

describe('NotifyService: desktop', () => {
  it('shows once, on the newest connection of the device', async () => {
    const h = harness({ devices: [deskDev('d1')] })
    h.presence.update('k1', h.report('d1', null, false))
    h.presence.update('k2', h.report('d1', null, false))
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    await flush()
    expect(h.shown).toEqual([
      {
        connId: 'k2',
        e: {
          event: 'notify:show',
          payload: { v: 1, kind: 'replied', tag: 'chat:c1', chatId: 'c1', title: 'Fix login', agent: 'news', at: 1000 }
        }
      }
    ])
    expect(h.sent).toEqual([])
  })

  it('sends nothing to a desktop device with no connection', async () => {
    const h = harness({ devices: [deskDev('d1')] })
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    await flush()
    expect(h.shown).toEqual([])
  })

  it('respects desktop toggles', async () => {
    const h = harness({ devices: [deskDev('d1', { ...DEFAULT_TOGGLES, replied: false })] })
    h.presence.update('k1', h.report('d1', null, false))
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    await flush()
    expect(h.shown).toEqual([])
  })
})

describe('NotifyService: task card questions', () => {
  const meta = (chatId: string, inFlight: boolean): ChatPush =>
    ({ chatId, kind: 'meta', meta: { ...chat(chatId, 'Fix login', 'news'), inFlight } }) as ChatPush

  it('a reply that put questions on its card is one waiting notice that opens the Inbox, not a reply', async () => {
    const h = harness()
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok', cardQuestions: true })
    await flush()
    expect(h.sent.map((s) => s.payload)).toEqual([
      { v: 1, kind: 'waiting', tag: 'chat:c1:waiting', chatId: 'c1', title: 'Fix login', agent: 'news', at: 1000, inbox: true }
    ])
    // Still waiting on a page load, as an approval card is.
    expect(h.svc.state().pending).toEqual({ c1: 1 })
  })

  it('goes with the waiting toggle, and an errored turn is still an error', async () => {
    const h = harness({ devices: [pushDev('p1', { toggles: { ...DEFAULT_TOGGLES, waiting: false } })] })
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok', cardQuestions: true })
    h.svc.turnEnded({ chatId: 'c2', agent: 'writer', outcome: 'error', cardQuestions: true })
    await flush()
    expect(h.kinds()).toEqual(['error'])
  })

  it("clears once the task chat's next turn starts (the user answered), and not before", async () => {
    const h = harness()
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok', cardQuestions: true })
    await flush()
    h.svc.chatPush(meta('c1', false))
    await flush()
    expect(h.broadcasts).toEqual([])
    h.svc.chatPush(meta('c1', true))
    await flush()
    expect(h.broadcasts).toEqual([{ event: 'notify:clear', payload: { chatId: 'c1', waitingOnly: true } }])
    expect(h.svc.state().pending).toEqual({})
  })

  it('held while the task chat is on screen, dropped when its next turn starts first', async () => {
    const h = harness({ devices: [pushDev('p1')] })
    h.presence.update('k1', h.report('p1', 'c1', true))
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok', cardQuestions: true })
    await flush()
    expect(h.sent).toEqual([])
    h.svc.chatPush(meta('c1', true))
    h.presence.update('k1', h.report('p1', null, false))
    await flush()
    expect(h.sent).toEqual([])
  })
})

describe('NotifyService: asked chats', () => {
  it('a turn end in an asked chat notifies nothing', async () => {
    const h = harness()
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok', asked: true })
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'error', asked: true })
    await flush()
    expect(h.sent).toEqual([])
  })

  it('a peer-asked chat has no asker here: its card is an approvals push not marked asked, and sends waiting, while its turn end stays silent', async () => {
    const h = harness()
    h.svc.chatPush({ chatId: 'c1', kind: 'approvals', pending: 1, agent: 'b' })
    await flush()
    expect(h.kinds()).toEqual(['waiting'])
    h.svc.turnEnded({ chatId: 'c1', agent: 'b', outcome: 'ok', asked: true })
    h.svc.turnEnded({ chatId: 'c1', agent: 'b', outcome: 'error', asked: true })
    await flush()
    expect(h.kinds()).toEqual(['waiting'])
  })
})

describe('NotifyService: workflows', () => {
  const run = { workflowId: 'w1', runId: 'r1', name: 'Nightly sync' }

  it('workflow turn end is silent', async () => {
    const h = harness()
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok', workflow: true })
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'error', workflow: true })
    await flush()
    expect(h.sent).toEqual([])
  })

  it('workflowWaiting sends waiting with run and title', async () => {
    const h = harness({ devices: [pushDev('p1'), pushDev('p2', { toggles: { ...DEFAULT_TOGGLES, waiting: false } })] })
    h.svc.workflowWaiting(run)
    await flush()
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0].payload).toEqual({
      v: 1,
      kind: 'waiting',
      tag: 'workflow:r1:waiting',
      chatId: null,
      title: 'Nightly sync needs your approval',
      at: 1000,
      run: { workflowId: 'w1', runId: 'r1' }
    })
  })

  it('workflowWaitingCleared broadcasts a clear by tag', async () => {
    const h = harness()
    h.svc.workflowWaitingCleared('r1')
    await flush()
    expect(h.broadcasts).toEqual([{ event: 'notify:clear', payload: { chatId: null, waitingOnly: true, tag: 'workflow:r1:waiting' } }])
  })

  it('workflowFailed uses routineFailed toggle', async () => {
    const h = harness({ devices: [pushDev('p1'), pushDev('p2', { toggles: { ...DEFAULT_TOGGLES, routineFailed: false } })] })
    h.svc.workflowFailed(run)
    await flush()
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0].endpoint).toBe('https://push.example/p1')
    expect(h.sent[0].payload).toMatchObject({
      kind: 'routine-failed',
      tag: 'workflow:r1',
      chatId: null,
      title: 'Nightly sync',
      run: { workflowId: 'w1', runId: 'r1' }
    })
  })

  it('a Notify push carries the message id', async () => {
    const h = harness({ devices: [pushDev('p1')] })
    h.svc.workflowMessage({ workflowId: 'w1', runId: 'r1', title: 'Done', messageId: 'v1' })
    await flush()
    expect(h.sent[0].payload).toMatchObject({ kind: 'workflow', message: 'v1' })
  })

  it('a waiting workflow push carries no message', async () => {
    const h = harness({ devices: [pushDev('p1')] })
    h.svc.workflowWaiting(run)
    await flush()
    expect(h.sent[0].payload).not.toHaveProperty('message')
  })

  it('workflowMessage ignores toggles but keeps the rate cap', async () => {
    const h = harness({ devices: [pushDev('p1', { toggles: OFF }), deskDev('d1', OFF)] })
    h.presence.update('k1', h.report('d1', null, false))
    h.svc.workflowMessage({ workflowId: 'w1', runId: 'r1', title: 'Done', body: 'x'.repeat(500) })
    await flush()
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0].payload).toMatchObject({
      kind: 'workflow',
      tag: 'workflow:r1',
      chatId: null,
      title: 'Done',
      run: { workflowId: 'w1', runId: 'r1' }
    })
    expect(h.sent[0].payload.body).toHaveLength(200)
    for (let i = 0; i < 15; i++) h.svc.workflowMessage({ workflowId: 'w1', runId: 'r1', title: `m${i}` })
    await flush()
    expect(h.sent).toHaveLength(10)
    h.advance(60_001)
    h.svc.workflowMessage({ workflowId: 'w1', runId: 'r1', title: 'later' })
    await flush()
    expect(h.sent).toHaveLength(11)
  })
})

describe('NotifyService: looking', () => {
  it('sends nothing to any device for the chat being looked at', async () => {
    const h = harness({ devices: [pushDev('p1'), deskDev('d1')] })
    h.presence.update('k1', h.report('d1', 'c1', true))
    h.svc.chatPush(approvals('c1', 1, 'news'))
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    await flush()
    expect(h.sent).toEqual([])
    expect(h.shown).toEqual([])
    h.svc.turnEnded({ chatId: 'c2', agent: 'writer', outcome: 'ok' })
    await flush()
    expect(h.kinds()).toEqual(['replied'])
    expect(h.sent[0].payload.chatId).toBe('c2')
    expect(h.shown.map((s) => s.e.event)).toEqual(['notify:show'])
  })

  it('starting to look broadcasts notify:clear for every kind', () => {
    const h = harness()
    h.presence.update('k1', h.report('d1', 'c1', true))
    expect(h.broadcasts).toEqual([{ event: 'notify:clear', payload: { chatId: 'c1', waitingOnly: false } }])
  })
})

describe('NotifyService: held events', () => {
  async function held(o: Opts = {}) {
    const h = harness(o)
    h.presence.update('k1', h.report('d1', 'c1', true))
    h.setNow(2000)
    return h
  }

  it('sends a held event when looking stops with no input after it', async () => {
    const h = await held()
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    await flush()
    expect(h.sent).toEqual([])
    h.setNow(3000)
    h.presence.update('k1', h.report('d1', 'c1', false, 1500))
    await flush()
    // Stamped when released: the chat's lookedAt is stamped then too, and an older at would read as already seen.
    expect(h.sent.map((s) => s.payload)).toEqual([
      { v: 1, kind: 'replied', tag: 'chat:c1', chatId: 'c1', title: 'Fix login', agent: 'news', at: 3000 }
    ])
    expect(h.sent[0].payload.at).toBeGreaterThan(2000)
    expect(h.sent[0].payload.at).toBeGreaterThanOrEqual(h.presence.lookedAt().c1)
  })

  it('keeps only the latest event per slot', async () => {
    const h = await held()
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    h.setNow(2500)
    h.svc.turnEnded({ chatId: 'c1', agent: 'writer', outcome: 'error' })
    h.svc.chatPush(approvals('c1', 1, 'news'))
    h.setNow(3000)
    h.presence.update('k1', h.report('d1', null, false, 2000))
    await flush()
    expect(h.sent.map((s) => [s.payload.kind, s.payload.agent, s.payload.at]).sort()).toEqual([
      ['error', 'writer', 3000],
      ['waiting', 'news', 3000]
    ])
  })

  it('drops a held event when input came after it', async () => {
    const h = await held()
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    h.setNow(3000)
    h.presence.update('k1', h.report('d1', 'c1', false, 0))
    await flush()
    expect(h.sent).toEqual([])
  })

  it('drops a held event when the user typed on the chat and then moved to another', async () => {
    const h = await held()
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    h.setNow(2500)
    h.presence.update('k1', h.report('d1', 'c1', true, 0))
    h.setNow(3000)
    h.presence.update('k1', h.report('d1', 'c2', true, 0))
    await flush()
    expect(h.sent).toEqual([])
  })

  it('drops a held waiting once pending is 0', async () => {
    const h = await held()
    h.svc.chatPush(approvals('c1', 1, 'news'))
    h.svc.chatPush(approvals('c1', 0))
    h.setNow(3000)
    h.presence.update('k1', h.report('d1', 'c1', false, 1500))
    await flush()
    expect(h.sent).toEqual([])
  })

  it('still sends a held waiting while pending is above 0', async () => {
    const h = await held()
    h.svc.chatPush(approvals('c1', 2, 'news'))
    h.svc.chatPush(approvals('c1', 1))
    h.setNow(3000)
    h.presence.update('k1', h.report('d1', 'c1', false, 1500))
    await flush()
    expect(h.kinds()).toEqual(['waiting'])
  })

  it('drops a held event for a chat that is gone', async () => {
    const h = await held()
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    h.chats.delete('c1')
    h.setNow(3000)
    h.presence.update('k1', h.report('d1', 'c1', false, 1500))
    await flush()
    expect(h.sent).toEqual([])
  })

  it('never pushes for a chat that is gone before the title is built', async () => {
    const h = harness()
    h.chats.delete('c1')
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    await flush()
    expect(h.sent).toEqual([])
  })

  it('chatRemoved drops held events and pending, and clears every kind', async () => {
    const h = await held()
    h.svc.chatPush(approvals('c1', 1, 'news'))
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    h.broadcasts.length = 0
    h.svc.chatRemoved('c1')
    expect(h.broadcasts).toEqual([{ event: 'notify:clear', payload: { chatId: 'c1', waitingOnly: false } }])
    expect(h.svc.state().pending).toEqual({})
    h.setNow(3000)
    h.presence.update('k1', h.report('d1', 'c1', false, 1500))
    await flush()
    expect(h.sent).toEqual([])
  })

  it('a socket drop sends held events only after the grace ends', async () => {
    const h = await held()
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    h.presence.drop('k1')
    await flush()
    expect(h.sent).toEqual([])
    h.advance(10_000)
    await flush()
    expect(h.kinds()).toEqual(['replied'])
  })

  it('a reconnect within the grace that looks again sends nothing', async () => {
    const h = await held()
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    h.presence.drop('k1')
    h.advance(5_000)
    h.presence.update('k9', h.report('d1', 'c1', true))
    h.advance(10_000)
    await flush()
    expect(h.sent).toEqual([])
  })
})

describe('NotifyService: turn ends', () => {
  it('ok is replied, error is error, stopped is nothing', async () => {
    const h = harness()
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'error' })
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'stopped' })
    await flush()
    expect(h.kinds()).toEqual(['replied', 'error'])
    expect(h.sent[1].payload).toEqual({ v: 1, kind: 'error', tag: 'chat:c1', chatId: 'c1', title: 'Fix login', agent: 'news', at: 1000 })
  })

  it("an error in a routine's chat is left to the routine failure", async () => {
    const h = harness({
      routineOfChat: { c1: 'r1' },
      routines: { r1: routine('r1', 'Nightly', { kind: 'new-chat', agent: 'news', cwd: '/' }) }
    })
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'error' })
    await flush()
    expect(h.sent).toEqual([])
  })
})

describe('NotifyService: council rounds', () => {
  const councilRoom = (h: ReturnType<typeof harness>) =>
    h.chats.set('cr', {
      ...chat('cr', 'Which approach?', 'group'),
      group: { members: ['a', 'b', 'c'], role: '', mode: 'council' }
    } as ChatMeta)

  it("is silent for a member's turn and tells once when the round ends with its final answer", async () => {
    const h = harness()
    councilRoom(h)
    for (const agent of ['a', 'b', 'c', 'a', 'b', 'c']) h.svc.turnEnded({ chatId: 'cr', agent, outcome: 'ok', council: true })
    await flush()
    expect(h.sent).toEqual([])
    h.svc.roundEnded({ chatId: 'cr', outcome: 'ok' })
    await flush()
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0].payload).toEqual({
      v: 1,
      kind: 'replied',
      tag: 'chat:cr',
      chatId: 'cr',
      title: 'Which approach?',
      agent: 'council',
      at: 1000
    })
  })

  it('reports a round that ended in an error as an error', async () => {
    const h = harness()
    councilRoom(h)
    h.svc.roundEnded({ chatId: 'cr', outcome: 'error' })
    await flush()
    expect(h.kinds()).toEqual(['error'])
  })

  it('follows the presence rules: nothing while the user looks at the room, the round end released when they look away', async () => {
    const h = harness({ devices: [deskDev('d1')] })
    councilRoom(h)
    h.presence.update('k1', h.report('d1', 'cr', true))
    h.svc.roundEnded({ chatId: 'cr', outcome: 'ok' })
    await flush()
    expect(h.shown).toEqual([])
    h.presence.update('k1', h.report('d1', 'c2', true))
    await flush()
    expect(h.shown.map((x) => (x.e.payload as NotifyPayload).kind)).toEqual(['replied'])
  })

  it('still tells for the member turns of a plain room', async () => {
    const h = harness()
    h.chats.set('pr', { ...chat('pr', 'Plain room', 'group'), group: { members: ['a', 'b'], role: '' } } as ChatMeta)
    h.svc.turnEnded({ chatId: 'pr', agent: 'a', outcome: 'ok' })
    await flush()
    expect(h.kinds()).toEqual(['replied'])
  })
})

describe('NotifyService: routine slots', () => {
  it('a routine that opens a new chat per run keys the slot by routine', async () => {
    const h = harness({
      routineOfChat: { c1: 'r1' },
      routines: { r1: routine('r1', 'Nightly', { kind: 'new-chat', agent: 'news', cwd: '/' }) }
    })
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    h.svc.chatPush(approvals('c1', 1, 'news'))
    await flush()
    expect(h.sent.map((s) => s.payload.tag).sort()).toEqual(['routine:r1', 'routine:r1:waiting'])
    expect(h.sent.every((s) => s.payload.chatId === 'c1')).toBe(true)
  })

  it('a new-group routine keys the slot by routine too', async () => {
    const h = harness({
      routineOfChat: { c1: 'r1' },
      routines: { r1: routine('r1', 'Nightly', { kind: 'new-group', members: ['news'], role: '', cwd: '/' }) }
    })
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    await flush()
    expect(h.sent[0].payload.tag).toBe('routine:r1')
  })

  it('a routine that runs in an existing chat keeps the chat slot', async () => {
    const h = harness({ routineOfChat: { c1: 'r1' }, routines: { r1: routine('r1', 'Nightly', { kind: 'chat', chatId: 'c1' }) } })
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    await flush()
    expect(h.sent[0].payload.tag).toBe('chat:c1')
  })
})

describe('NotifyService: routine failures', () => {
  const r1 = routine('r1', 'Nightly digest', { kind: 'new-chat', agent: 'news', cwd: '/' })

  it('a failed turn gives error when only the error toggle is on', async () => {
    const h = harness({
      devices: [pushDev('p1', { toggles: { ...DEFAULT_TOGGLES, routineFailed: false } })],
      routines: { r1 },
      routineOfChat: { c1: 'r1' }
    })
    h.svc.routineFailed({ routineId: 'r1', chatId: 'c1', cause: 'turn' })
    await flush()
    expect(h.sent.map((s) => s.payload)).toEqual([
      { v: 1, kind: 'error', tag: 'routine:r1', chatId: 'c1', title: 'Fix login', agent: 'news', at: 1000 }
    ])
  })

  it('a failed turn gives routine-failed when that toggle is on', async () => {
    const h = harness({ routines: { r1 }, routineOfChat: { c1: 'r1' } })
    h.svc.routineFailed({ routineId: 'r1', chatId: 'c1', cause: 'turn' })
    await flush()
    expect(h.kinds()).toEqual(['routine-failed'])
  })

  it("the user's own action or a restart sends nothing", async () => {
    const h = harness({ routines: { r1 } })
    h.svc.routineFailed({ routineId: 'r1', chatId: 'c1', cause: 'user' })
    h.svc.routineFailed({ routineId: 'r1', chatId: null, cause: 'restart' })
    await flush()
    expect(h.sent).toEqual([])
  })

  it('with no chat, the title is the routine name and the slot is the routine', async () => {
    const h = harness({ routines: { r1 } })
    h.svc.routineFailed({ routineId: 'r1', chatId: null, cause: 'start' })
    await flush()
    expect(h.sent.map((s) => s.payload)).toEqual([
      { v: 1, kind: 'routine-failed', tag: 'routine:r1', chatId: null, title: 'Nightly digest', at: 1000 }
    ])
  })
})

describe('NotifyService: rate cap', () => {
  it('drops the 11th replied in a minute and logs the label, never the endpoint', async () => {
    const h = harness()
    for (let i = 0; i < 11; i++) h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    await flush()
    expect(h.sent).toHaveLength(10)
    const capped = h.logs.filter((l) => l.includes('"Phone"'))
    expect(capped).toHaveLength(1)
    expect(h.logs.join('\n')).not.toContain('push.example')
  })

  it('never caps waiting', async () => {
    const h = harness()
    for (let i = 0; i < 11; i++) h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    for (let i = 1; i <= 3; i++) h.svc.chatPush(approvals('c1', i, 'news'))
    await flush()
    expect(h.kinds().filter((k) => k === 'waiting')).toHaveLength(3)
  })
})

describe('NotifyService: push outcomes', () => {
  it('gone removes the binding, keeps the record and logs the label and status', async () => {
    const h = harness({ outcome: () => ({ outcome: 'gone', status: 410 }) })
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    await flush()
    const rec = await h.store.get('p1')
    expect(rec).not.toBeNull()
    expect(rec?.push).toBeUndefined()
    expect(h.logs).toContain('push to "Phone" failed: 410')
    expect(h.logs.join('\n')).not.toContain('push.example')
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    await flush()
    expect(h.sent).toHaveLength(1)
  })

  it('gone keeps a subscription that replaced the failed one meanwhile', async () => {
    const h = harness({
      outcome: (store) => {
        store.list[0] = { ...store.list[0], push: { ...store.list[0].push!, endpoint: 'https://push.example/new' } }
        return { outcome: 'gone', status: 410 }
      }
    })
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    await flush()
    expect((await h.store.get('p1'))?.push?.endpoint).toBe('https://push.example/new')
  })

  it('a failure with no status logs error', async () => {
    const h = harness({ outcome: () => ({ outcome: 'failed', status: null }) })
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    await flush()
    expect(h.logs).toEqual(['push to "Phone" failed: error'])
    expect((await h.store.get('p1'))?.push).toBeDefined()
  })

  it('a failure with a status logs it and never the title', async () => {
    const h = harness({ outcome: () => ({ outcome: 'failed', status: 503 }) })
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    await flush()
    expect(h.logs).toEqual(['push to "Phone" failed: 503'])
  })
})

describe('NotifyService: sessions', () => {
  const PAUSED = { v: 1, kind: 'paused', tag: 'paused', chatId: null, title: 'ZumiBot', at: 1000 }

  it('sessionEnded pauses the devices bound to that session, once', async () => {
    const h = harness({ devices: [pushDev('p1', { sessionKey: 'k1' }), pushDev('p2', { sessionKey: 'k2' }), deskDev('d1')] })
    h.svc.sessionEnded('k1')
    await flush()
    expect(h.sent).toEqual([{ endpoint: 'https://push.example/p1', payload: PAUSED, subject: 'https://bot.example' }])
    expect((await h.store.get('p1'))?.push?.paused).toBe(true)
    expect((await h.store.get('p2'))?.push?.paused).toBe(false)
    h.sent.length = 0
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    h.svc.sessionEnded('k1')
    await flush()
    expect(h.sent.map((s) => s.endpoint)).toEqual(['https://push.example/p2'])
  })

  it('two session ends at once send one paused push', async () => {
    const h = harness({ devices: [pushDev('p1', { sessionKey: 'k1' })] })
    h.svc.sessionEnded('k1')
    h.svc.sessionEnded('all')
    await flush()
    expect(h.kinds()).toEqual(['paused'])
  })

  it('an event that listed the devices before a pause sends no second paused push', async () => {
    const h = harness({ devices: [pushDev('p1', { sessionKey: 'k1' })], valid: () => false, slowValid: true })
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    // Let the event get past its own checks and park on the session check before the pause starts.
    for (let i = 0; i < 20; i++) await Promise.resolve()
    h.svc.sessionEnded('k1')
    await flush()
    expect(h.kinds()).toEqual(['paused'])
  })

  it('a device rebound to a new session while its pause is sent stays unpaused', async () => {
    const h = harness({
      devices: [pushDev('p1', { sessionKey: 'k1' })],
      outcome: (store) => {
        store.list[0] = { ...store.list[0], push: { ...store.list[0].push!, sessionKey: 'k2' } }
        return { outcome: 'sent', status: 201 }
      }
    })
    h.svc.sessionEnded('k1')
    await flush()
    const rec = await h.store.get('p1')
    expect(rec?.push?.sessionKey).toBe('k2')
    expect(rec?.push?.paused).toBe(false)
  })

  it('an expired binding rebound before its pause starts is not paused at all', async () => {
    const h = harness({ devices: [pushDev('p1', { sessionKey: 'k1' })], valid: (k) => k !== 'k1', slowValid: true })
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    for (let i = 0; i < 20; i++) await Promise.resolve()
    h.store.list[0] = { ...h.store.list[0], push: { ...h.store.list[0].push!, sessionKey: 'k2' } }
    await flush()
    expect(h.sent).toEqual([])
    expect((await h.store.get('p1'))?.push?.paused).toBe(false)
  })

  it("sessionEnded('all') pauses every push device", async () => {
    const h = harness({ devices: [pushDev('p1', { sessionKey: 'k1' }), pushDev('p2', { sessionKey: 'k2' })] })
    h.svc.sessionEnded('all')
    await flush()
    expect(h.kinds()).toEqual(['paused', 'paused'])
    expect((await h.store.get('p1'))?.push?.paused).toBe(true)
    expect((await h.store.get('p2'))?.push?.paused).toBe(true)
  })

  it('an expired session sends paused instead, once', async () => {
    const h = harness({ devices: [pushDev('p1', { sessionKey: 'old' }), pushDev('p2', { sessionKey: 'k2' })], valid: (k) => k !== 'old' })
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    h.svc.chatPush(approvals('c1', 1, 'news'))
    await flush()
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    await flush()
    const toP1 = h.sent.filter((s) => s.endpoint.endsWith('/p1')).map((s) => s.payload.kind)
    expect(toP1).toEqual(['paused'])
    expect(h.sent.filter((s) => s.endpoint.endsWith('/p2'))).toHaveLength(3)
    expect((await h.store.get('p1'))?.push?.paused).toBe(true)
  })
})

describe('NotifyService: test', () => {
  it('returns none when the push failed', async () => {
    const h = harness({ outcome: () => ({ outcome: 'failed', status: 500 }) })
    await expect(h.svc.test('p1')).resolves.toBe('none')
    expect(h.sent).toHaveLength(1)
  })

  it('returns none when the subscription is gone, and removes it', async () => {
    const h = harness({ outcome: () => ({ outcome: 'gone', status: 410 }) })
    await expect(h.svc.test('p1')).resolves.toBe('none')
    expect((await h.store.get('p1'))?.push).toBeUndefined()
  })

  it('returns sent when the push service took it', async () => {
    const h = harness()
    await expect(h.svc.test('p1')).resolves.toBe('sent')
  })

  it('ignores toggles and presence', async () => {
    const h = harness({ devices: [pushDev('p1', { toggles: OFF })] })
    h.presence.update('k1', h.report('p1', 'c1', true))
    await expect(h.svc.test('p1')).resolves.toBe('sent')
    expect(h.sent.map((s) => s.payload)).toEqual([{ v: 1, kind: 'test', tag: 'test', chatId: null, title: 'ZumiBot', at: 1000 }])
  })

  it('reaches a desktop device on its newest connection', async () => {
    const h = harness({ devices: [deskDev('d1', OFF)] })
    h.presence.update('k1', h.report('d1', null, false))
    h.presence.update('k2', h.report('d1', null, false))
    await expect(h.svc.test('d1')).resolves.toBe('sent')
    expect(h.shown.map((s) => s.connId)).toEqual(['k2'])
    expect(h.shown[0].e.event).toBe('notify:show')
  })

  it('never shows on a newer presence-only page (island, pop-out) of the same device', async () => {
    const h = harness({ devices: [deskDev('d1', OFF)] })
    h.presence.update('main', h.report('d1', null, false))
    h.presence.update('popout', { ...h.report('d1', null, false), device: false })
    await expect(h.svc.test('d1')).resolves.toBe('sent')
    expect(h.shown.map((s) => s.connId)).toEqual(['main'])
  })

  it('returns none for a device whose only page is presence-only', async () => {
    const h = harness({ devices: [deskDev('d1', OFF)] })
    h.presence.update('popout', { ...h.report('d1', null, false), device: false })
    await expect(h.svc.test('d1')).resolves.toBe('none')
    expect(h.shown).toEqual([])
  })

  it('returns none for an unknown, paused, unbound or unconnected device', async () => {
    const unbound = { ...pushDev('p3') }
    delete unbound.push
    const h = harness({ devices: [pushDev('p2', { paused: true }), unbound, deskDev('d1')] })
    await expect(h.svc.test('nope')).resolves.toBe('none')
    await expect(h.svc.test('p2')).resolves.toBe('none')
    await expect(h.svc.test('p3')).resolves.toBe('none')
    await expect(h.svc.test('d1')).resolves.toBe('none')
    expect(h.sent).toEqual([])
  })
})

describe('NotifyService: state', () => {
  it('returns pending counts per chat and when each chat was looked at', async () => {
    const h = harness()
    h.svc.chatPush(approvals('c1', 2, 'news'))
    h.svc.chatPush(approvals('c2', 1, 'writer'))
    h.presence.update('k1', h.report('d1', 'c2', true))
    const s = h.svc.state()
    expect(s.pending).toEqual({ c1: 2, c2: 1 })
    expect(s.lookedAt).toEqual(h.presence.lookedAt())
    expect(s.lookedAt).toEqual({ c2: 1000 })
    s.pending.c1 = 99
    expect(h.svc.state().pending.c1).toBe(2)
  })
})

describe('NotifyService: failures', () => {
  function everything(h: ReturnType<typeof harness>) {
    h.svc.chatPush(approvals('c1', 1, 'news'))
    h.svc.chatPush(approvals('c1', 0))
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'error' })
    h.svc.routineFailed({ routineId: 'r1', chatId: null, cause: 'start' })
    h.svc.routineFailed({ routineId: 'r1', chatId: 'c1', cause: 'turn' })
    h.svc.sessionEnded('k1')
    h.svc.sessionEnded('all')
    h.svc.started('c1')
    h.svc.stopped('c1')
    h.svc.chatRemoved('c1')
    h.svc.state()
  }

  it('a throwing send never throws out, and the log has no endpoint', async () => {
    const h = harness({ sendThrows: true, routines: { r1: routine('r1', 'N', { kind: 'chat', chatId: 'c1' }) } })
    expect(() => everything(h)).not.toThrow()
    await expect(h.svc.test('p1')).resolves.toBe('none')
    await flush()
    expect(h.logs.length).toBeGreaterThan(0)
    expect(h.logs.join('\n')).not.toContain('push.example')
  })

  it('a throwing chats.get or store never throws out', async () => {
    const h = harness({ chatsThrow: true })
    h.store.failDevices = true
    h.store.failGet = true
    expect(() => everything(h)).not.toThrow()
    await expect(h.svc.test('p1')).resolves.toBe('none')
    await flush()
    expect(h.sent).toEqual([])
  })
})

describe('NotifyService: local mode', () => {
  it('never pushes and never touches the VAPID keys, but desktop still works', async () => {
    const h = harness({ mode: 'local', devices: [pushDev('p1'), deskDev('d1')] })
    h.presence.update('k1', h.report('d1', null, false))
    h.svc.chatPush(approvals('c1', 1, 'news'))
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    h.svc.sessionEnded('all')
    await expect(h.svc.test('p1')).resolves.toBe('none')
    await flush()
    expect(h.sent).toEqual([])
    expect(h.store.vapidCalls).toBe(0)
    expect(h.shown.map((s) => s.e.event)).toEqual(['notify:show', 'notify:show'])
  })
})

describe('NotifyService: channel targets', () => {
  const target = (o: { toggles?: Partial<ChannelNotifyToggles> | null; drives?: string[] } = {}) => {
    const got: NotifyPayload[] = []
    const t: NotifyTarget & { got: NotifyPayload[] } = {
      id: 'channel:telegram',
      label: 'Telegram',
      got,
      toggles: async () => (o.toggles === null ? null : { ...DEFAULT_CHANNEL_TOGGLES, ...o.toggles }),
      drives: (chatId) => (o.drives ?? []).includes(chatId),
      send: async (p) => {
        got.push(p)
        return true
      }
    }
    return t
  }
  const turnEnd = (chatId: string, outcome: 'ok' | 'error' = 'ok') => ({ chatId, agent: 'news', outcome })

  it('sends what its own toggles allow, off by default, beside the devices', async () => {
    const off = target()
    const on = target({ toggles: { replied: true, waiting: true } })
    const h = harness({ targets: [off, on] })
    h.svc.turnEnded(turnEnd('c1'))
    h.svc.chatPush(approvals('c1', 1, 'news'))
    h.svc.turnEnded(turnEnd('c2', 'error'))
    await flush()
    expect(off.got).toEqual([])
    expect(on.got.map((p) => [p.kind, p.chatId, p.title])).toEqual([
      ['replied', 'c1', 'Fix login'],
      ['waiting', 'c1', 'Fix login']
    ])
    expect(h.kinds()).toEqual(['replied', 'waiting', 'error'])
  })

  it('is never told about a chat whose turn already talks to it, while push devices still are', async () => {
    const t = target({ toggles: { replied: true, waiting: true, error: true }, drives: ['c1'] })
    const h = harness({ targets: [t] })
    h.svc.turnEnded(turnEnd('c1'))
    h.svc.chatPush(approvals('c1', 1, 'news'))
    h.svc.turnEnded(turnEnd('c2'))
    await flush()
    expect(t.got.map((p) => p.chatId)).toEqual(['c2'])
    expect(h.kinds()).toEqual(['replied', 'waiting', 'replied'])
  })

  it('follows presence: held while someone looks, dropped when input followed, sent when they look away', async () => {
    const t = target({ toggles: { replied: true } })
    const h = harness({ targets: [t] })
    h.presence.update('k1', h.report('d1', 'c1', true))
    h.advance(10)
    h.svc.turnEnded(turnEnd('c1'))
    await flush()
    expect(t.got).toEqual([])
    h.presence.update('k1', h.report('d1', null, false))
    await flush()
    expect(t.got.map((p) => p.kind)).toEqual(['replied'])
    // Input after the event: seen on screen, never sent.
    h.presence.update('k1', h.report('d1', 'c2', true))
    h.advance(10)
    h.svc.turnEnded(turnEnd('c2'))
    await flush()
    h.advance(10)
    h.presence.update('k1', h.report('d1', 'c2', true, 0))
    h.presence.update('k1', h.report('d1', null, false))
    await flush()
    expect(t.got.map((p) => p.chatId)).toEqual(['c1'])
  })

  it('takes a workflow Notify step only under its own toggle, and a failed run under routineFailed', async () => {
    const t = target({ toggles: { workflow: true, routineFailed: true } })
    const h = harness({ targets: [t] })
    h.svc.workflowMessage({ workflowId: 'w', runId: 'r', title: 'Daily report', body: 'secret numbers', messageId: 'm1' })
    h.svc.workflowFailed({ workflowId: 'w', runId: 'r2', name: 'Nightly' })
    await flush()
    expect(t.got.map((p) => [p.kind, p.title])).toEqual([
      ['workflow', 'Daily report'],
      ['routine-failed', 'Nightly']
    ])
    // The channel's words drop a Notify step's own text: it stays in the Inbox.
    expect(JSON.stringify(channelNotifyText(t.got[0]))).not.toContain('secret numbers')
    const quiet = target({ toggles: { routineFailed: true } })
    const h2 = harness({ targets: [quiet] })
    h2.svc.workflowMessage({ workflowId: 'w', runId: 'r', title: 'Daily report' })
    await flush()
    expect(quiet.got).toEqual([])
  })

  it('shiftReport goes to a device with the toggle on and not to one with it off', async () => {
    const h = harness({ devices: [pushDev('p1'), pushDev('p2', { toggles: { ...DEFAULT_TOGGLES, nightShift: false } })] })
    h.svc.shiftReport({ shiftId: 's1', title: 'Night Shift · Fri 28 Nov', body: '2 ready · $3.40' })
    await flush()
    expect(h.sent.map((s) => s.endpoint)).toEqual(['https://push.example/p1'])
    const p = h.sent[0].payload
    expect(p).toMatchObject({
      kind: 'shift',
      chatId: null,
      title: 'Night Shift · Fri 28 Nov',
      body: '2 ready · $3.40',
      message: 's1',
      tag: 'shift:s1'
    })
  })

  const reminder = (o: Partial<Reminder> = {}): Reminder => ({
    id: 'r1',
    text: 'call Ali',
    at: 1000,
    target: { kind: 'none' },
    setBy: 'user',
    via: 'composer',
    createdAt: 1,
    firedAt: null,
    late: false,
    snoozes: 0,
    done: null,
    updatedAt: 1,
    ...o
  })

  it('twin report goes to devices and channels with the toggle, quiet hours or not; a channel gets the count only', async () => {
    const on = target({ toggles: { twinReport: true } })
    const off = target()
    const h = harness({
      devices: [pushDev('p1'), pushDev('p2', { toggles: { ...DEFAULT_TOGGLES, twinReport: false } })],
      targets: [on, off],
      quietNow: async () => ({ start: 0, end: 9e12 })
    })
    const body = 'Answered 1 question for you.\nCoder: Runner? → Vitest'
    h.svc.twinReport({ title: "Your twin's daily report", body })
    await flush()
    expect(h.sent.map((s) => s.endpoint)).toEqual(['https://push.example/p1'])
    expect(h.sent[0].payload).toMatchObject({ kind: 'twin-report', chatId: null, title: "Your twin's daily report", body })
    expect(on.got.map((p) => p.kind)).toEqual(['twin-report'])
    expect(channelNotifyText(on.got[0]).line).toBe('Answered 1 question for you. See them in Settings › Your twin.')
    expect(off.got).toEqual([])
  })

  it('reminder goes to devices with the toggle, not to one with it off', async () => {
    const h = harness({ devices: [pushDev('p1'), pushDev('p2', { toggles: { ...DEFAULT_TOGGLES, reminders: false } })] })
    h.svc.reminder(reminder())
    await flush()
    expect(h.sent.map((s) => s.endpoint)).toEqual(['https://push.example/p1'])
    expect(h.sent[0].payload).toMatchObject({
      kind: 'reminder',
      tag: 'reminder:r1',
      chatId: null,
      title: '⏰ Reminder',
      body: 'call Ali',
      inbox: true
    })
  })

  it('a reminder for a chat opens that chat, one for a card opens the card, and none opens the Inbox', async () => {
    const h = harness({ devices: [pushDev('p1')] })
    h.svc.reminder(reminder({ id: 'a', target: { kind: 'chat', chatId: 'c1', itemId: 'i1' } }))
    h.svc.reminder(reminder({ id: 'b', target: { kind: 'card', id: 'card1' } }))
    await flush()
    const by = (tag: string) => h.sent.find((s) => s.payload.tag === tag)!.payload
    expect(by('reminder:a')).toMatchObject({ chatId: 'c1' })
    expect(by('reminder:a')).not.toHaveProperty('inbox')
    expect(by('reminder:b')).toMatchObject({ chatId: null, card: 'card1' })
    expect(by('reminder:b')).not.toHaveProperty('inbox')
  })

  it('reminder for a card target carries card and no inbox', async () => {
    const h = harness({ devices: [pushDev('p1')] })
    h.svc.reminder(reminder({ target: { kind: 'card', id: 'card9' } }))
    await flush()
    expect(h.sent[0].payload).toMatchObject({ kind: 'reminder', chatId: null, card: 'card9' })
    expect(h.sent[0].payload).not.toHaveProperty('inbox')
  })

  it("keeps a private reminder's words here, also after its chat is deleted, and sends an ordinary one whole", async () => {
    const h = harness({ devices: [pushDev('p1')] })
    h.chats.get('c1')!.private = true
    const at = (id: string, chatId: string, o: Partial<Reminder> = {}) =>
      h.svc.reminder(reminder({ id, text: `words of ${id}`, target: { kind: 'chat', chatId }, ...o }))
    at('turned', 'c1')
    at('deleted', 'gone', { private: true })
    at('ordinary', 'gone')
    await flush()
    const body = (id: string) => h.sent.find((s) => s.payload.tag === `reminder:${id}`)!.payload.body
    expect(body('turned')).toBe('Open ZumiBot to read it')
    expect(body('deleted')).toBe('Open ZumiBot to read it')
    expect(body('ordinary')).toBe('words of ordinary')
  })

  it('reminder cuts a long text at 140 characters', async () => {
    const h = harness({ devices: [pushDev('p1')] })
    h.svc.reminder(reminder({ text: 'x'.repeat(300) }))
    await flush()
    expect(h.sent[0].payload.body).toBe('x'.repeat(140))
  })

  it("a late reminder's title says late", async () => {
    const t = target()
    const h = harness({ devices: [pushDev('p1')], targets: [t] })
    h.svc.reminder(reminder({ late: true }))
    await flush()
    expect(h.sent[0].payload.title).toBe('⏰ Reminder (late)')
    expect(t.got[0].title).toBe('⏰ Reminder (late)')
  })

  it('reminder is not held while the chat is looked at', async () => {
    const h = harness({ devices: [pushDev('p1')] })
    h.presence.update('k1', h.report('d1', 'c1', true))
    h.svc.reminder(reminder({ target: { kind: 'chat', chatId: 'c1' } }))
    await flush()
    expect(h.sent.map((s) => s.payload.kind)).toEqual(['reminder'])
  })

  it('reminder goes to a paired channel by default, with title and text', async () => {
    const t = target()
    const off = target({ toggles: { reminders: false } })
    const h = harness({ devices: [], targets: [t, off] })
    h.svc.reminder(reminder())
    await flush()
    expect(t.got.map((p) => [p.kind, p.tag])).toEqual([['reminder', 'reminder:r1']])
    expect(channelNotifyText(t.got[0])).toEqual({ title: '⏰ Reminder', line: 'call Ali' })
    expect(off.got).toEqual([])
  })

  it('a reminder goes to a channel target through its reminder() with the whole reminder, not send', async () => {
    const whole: Reminder[] = []
    const t = Object.assign(target(), {
      reminder: async (r: Reminder) => {
        whole.push(r)
        return true
      }
    })
    const h = harness({ devices: [], targets: [t] })
    const r = reminder({ late: true })
    h.svc.reminder(r)
    await flush()
    expect(whole).toEqual([r])
    expect(t.got).toEqual([])
  })

  it('a target without reminder() gets the plain notice as before', async () => {
    const t = target()
    const h = harness({ devices: [], targets: [t] })
    h.svc.reminder(reminder())
    await flush()
    expect(t.got.map((p) => p.kind)).toEqual(['reminder'])
  })

  it('the channel reminders toggle off skips the target, reminder() included', async () => {
    let called = 0
    const t = Object.assign(target({ toggles: { reminders: false } }), {
      reminder: async () => (called++, true)
    })
    const h = harness({ devices: [], targets: [t] })
    h.svc.reminder(reminder())
    await flush()
    expect(called).toBe(0)
    expect(t.got).toEqual([])
  })

  it('the rate cap still applies to a channel reminder', async () => {
    let called = 0
    const t = Object.assign(target(), { reminder: async () => (called++, true) })
    const h = harness({ devices: [], targets: [t] })
    for (let i = 0; i < 11; i++) h.svc.reminder(reminder({ id: `r${i}` }))
    await flush()
    expect(called).toBe(10)
    expect(h.logs.filter((l) => l.includes('"Telegram"'))).toHaveLength(1)
  })

  it('shiftReport goes to a channel only under its own toggle, and is not held by presence', async () => {
    const on = target({ toggles: { nightShift: true } })
    const off = target({ toggles: { replied: true, workflow: true, waiting: true } })
    const h = harness({ devices: [], targets: [on, off] })
    h.svc.shiftReport({ shiftId: 's1', title: 'Night Shift · Fri 28 Nov', body: '2 ready' })
    await flush()
    expect(on.got.map((p) => [p.kind, p.message])).toEqual([['shift', 's1']])
    expect(off.got).toEqual([])
  })

  it('shiftReport hands the whole report to a channel that can show it, once built, and only under its toggle', async () => {
    const reports: unknown[] = []
    const withReport = (o: Parameters<typeof target>[0]) => {
      const t = target(o)
      return Object.assign(t, {
        shiftReport: async (r: unknown) => {
          reports.push(r)
          return true
        }
      })
    }
    const on = withReport({ toggles: { nightShift: true } })
    const off = withReport({ toggles: { replied: true } })
    const plain = target({ toggles: { nightShift: true } }) // a target with no report form gets the notice
    const h = harness({ devices: [], targets: [on, off, plain] })
    const report = { entry: { id: 's1' }, lines: [], url: null }
    let built = 0
    h.svc.shiftReport({
      shiftId: 's1',
      title: 'Night Shift',
      body: '2 ready',
      report: async () => {
        built++
        return report as never
      }
    })
    await flush()
    expect(reports).toEqual([report])
    expect(on.got).toEqual([]) // the report replaced the notice
    expect(off.got).toEqual([])
    expect(plain.got.map((p) => p.kind)).toEqual(['shift'])
    expect(built).toBe(1)
  })

  it('shiftReport builds nothing when no channel is on, and falls back to the notice when it cannot be built', async () => {
    let built = 0
    const none = Object.assign(target({ toggles: { replied: true } }), { shiftReport: async () => true })
    const h = harness({ devices: [], targets: [none] })
    h.svc.shiftReport({ shiftId: 's1', title: 'T', body: 'b', report: async () => (built++, null) })
    await flush()
    expect(built).toBe(0)
    const fall = Object.assign(target({ toggles: { nightShift: true } }), { shiftReport: async () => true })
    const h2 = harness({ devices: [], targets: [fall] })
    h2.svc.shiftReport({
      shiftId: 's1',
      title: 'T',
      body: 'b',
      report: async () => {
        throw new Error('boom')
      }
    })
    await flush()
    expect(fall.got.map((p) => p.kind)).toEqual(['shift'])
  })

  it('a target that cannot take one (not paired, not running here) gets nothing; a throwing one breaks nothing', async () => {
    const none = target({ toggles: null })
    const broken: NotifyTarget = {
      id: 'channel:slack',
      label: 'Slack',
      toggles: async () => {
        throw new Error('boom')
      },
      drives: () => false,
      send: async () => true
    }
    const h = harness({ targets: [none, broken] })
    h.svc.turnEnded(turnEnd('c1'))
    await flush()
    expect(none.got).toEqual([])
    expect(h.kinds()).toEqual(['replied'])
    expect(h.logs).toContain('notify: "Slack" failed')
  })

  it('caps a channel at 10 non-waiting notifications a minute, like a device', async () => {
    const t = target({ toggles: { replied: true } })
    const h = harness({ targets: [t], devices: [] })
    for (let i = 0; i < 12; i++) h.svc.turnEnded(turnEnd('c1'))
    await flush()
    expect(t.got).toHaveLength(10)
    expect(h.logs.filter((l) => l === 'notify: rate cap dropped a replied notification for "Telegram"')).toHaveLength(2)
  })
})

describe('NotifyService: muted chats', () => {
  const target = () => {
    const got: NotifyPayload[] = []
    const t: NotifyTarget & { got: NotifyPayload[] } = {
      id: 'channel:telegram',
      label: 'Telegram',
      got,
      toggles: async () => ({ ...DEFAULT_CHANNEL_TOGGLES, replied: true, waiting: true, error: true }),
      drives: () => false,
      send: async (p) => {
        got.push(p)
        return true
      }
    }
    return t
  }
  const mute = (h: ReturnType<typeof harness>, id: string) => h.chats.set(id, { ...h.chats.get(id)!, muted: true })
  const turnEnd = (chatId: string, outcome: 'ok' | 'error') => ({ chatId, agent: 'news', outcome })

  it("a muted chat's replied, error and waiting reach no device and no target", async () => {
    const t = target()
    const h = harness({ devices: [pushDev('p1'), deskDev('d1')], targets: [t] })
    h.presence.update('k1', h.report('d1', null, false)) // d1 has a live connection
    mute(h, 'c1')
    h.svc.turnEnded(turnEnd('c1', 'ok'))
    h.svc.turnEnded(turnEnd('c1', 'error'))
    h.svc.chatPush(approvals('c1', 1, 'news'))
    await flush()
    expect(h.sent).toEqual([])
    expect(h.shown).toEqual([])
    expect(t.got).toEqual([])
    // Another chat is not muted by it.
    h.svc.turnEnded(turnEnd('c2', 'ok'))
    await flush()
    expect(h.kinds()).toEqual(['replied'])
    expect(t.got.map((p) => p.chatId)).toEqual(['c2'])
  })

  it("a muted chat's held event (looked at, then left) is not sent either", async () => {
    const h = harness()
    h.presence.update('k1', h.report('d1', 'c1', true))
    mute(h, 'c1')
    h.svc.turnEnded(turnEnd('c1', 'ok'))
    await flush()
    h.setNow(3000)
    h.presence.update('k1', h.report('d1', 'c1', false, 1500))
    await flush()
    expect(h.sent).toEqual([])
  })

  it("a muted chat's spend-cap notice is not sent, an unmuted one and a run's are", async () => {
    const t = target()
    const h = harness({ targets: [t] })
    mute(h, 'c1')
    const cap = (chatId: string | null, tag: string) => ({ title: 'Cap', body: '$5 of $5', chatId, tag })
    h.svc.spendCap(cap('c1', 'cap:c1'))
    await flush()
    expect(h.sent).toEqual([])
    expect(t.got).toEqual([])
    h.svc.spendCap(cap('c2', 'cap:c2'))
    h.svc.spendCap(cap(null, 'cap:none'))
    await flush()
    expect(h.sent.map((s) => s.payload.tag).sort()).toEqual(['cap:c2', 'cap:none'])
  })

  it('a mini-app share notice goes to devices and targets under the waiting toggle, never held by a chat', async () => {
    const t = target()
    const h = harness({ targets: [t] })
    h.svc.miniAppShare({ title: 'Shared app paused', body: 'b', tag: 'miniapp-share' })
    await flush()
    expect(h.sent.map((s) => [s.payload.kind, s.payload.tag])).toEqual([['miniapp-share', 'miniapp-share']])
    expect(t.got).toHaveLength(1)
  })

  it('a reminder for a muted chat still goes out', async () => {
    const h = harness()
    mute(h, 'c1')
    h.svc.reminder({
      id: 'r1',
      text: 'call Ali',
      at: 1000,
      target: { kind: 'chat', chatId: 'c1' },
      setBy: 'user',
      via: 'composer',
      createdAt: 1,
      firedAt: null,
      late: false,
      snoozes: 0,
      done: null,
      updatedAt: 1
    } as Reminder)
    await flush()
    expect(h.sent.map((s) => [s.payload.kind, s.payload.chatId])).toEqual([['reminder', 'c1']])
  })

  it('unmuting: a waiting still pending is not re-sent', async () => {
    const h = harness()
    mute(h, 'c1')
    h.svc.chatPush(approvals('c1', 1, 'news'))
    await flush()
    expect(h.sent).toEqual([])
    expect(h.svc.state().pending).toEqual({ c1: 1 }) // bookkeeping runs as before
    h.chats.set('c1', { ...h.chats.get('c1')!, muted: undefined })
    const before = h.broadcasts.length
    h.svc.chatPush(approvals('c1', 1, 'news')) // the same count again: no rise
    await flush()
    expect(h.sent).toEqual([])
    expect(h.svc.state().pending).toEqual({ c1: 1 })
    expect(h.broadcasts).toHaveLength(before)
  })
})

describe('NotifyService: website embeds', () => {
  const embedChat = (h: ReturnType<typeof harness>, id: string, extra: Partial<ChatMeta> = {}) =>
    h.chats.set(id, {
      ...chat(id, 'Docs · visitor abcd', 'helper'),
      embed: { embedId: 'e1', visitorId: 'abcdEFGHijklMNOPqrstuv' },
      ...extra
    })
  const notice = (n: 'new' | 'human' | 'message' | 'cap' | 'visitorCap', chatId: string | null = 'w1') => ({
    notice: n,
    embedId: 'e1',
    embedName: 'Docs',
    chatId
  })
  const target = () => {
    const got: NotifyPayload[] = []
    const t: NotifyTarget & { got: NotifyPayload[] } = {
      id: 'channel:telegram',
      label: 'Telegram',
      got,
      toggles: async () => ({ ...DEFAULT_CHANNEL_TOGGLES, waiting: true }),
      drives: () => false,
      send: async (p) => {
        got.push(p)
        return true
      }
    }
    return t
  }

  it('tells a device with Needs you on, with the title and a fixed line, and opens the chat', async () => {
    const h = harness()
    embedChat(h, 'w1')
    h.svc.embedNotice(notice('new'))
    h.svc.embedNotice(notice('human'))
    h.svc.embedNotice(notice('message'))
    await flush()
    expect(h.sent.map((s) => [s.payload.kind, s.payload.chatId, s.payload.title])).toEqual([
      ['embed', 'w1', 'New website chat: Docs'],
      ['embed', 'w1', 'A visitor asked for a person: Docs'],
      ['embed', 'w1', 'Docs: new message from a visitor']
    ])
    expect(h.sent.every((s) => typeof s.payload.body === 'string' && s.payload.body.length > 0 && s.payload.tag === 'chat:w1')).toBe(true)
  })

  it('never puts text of the chat in a payload', async () => {
    const h = harness()
    embedChat(h, 'w1', { title: 'my password is hunter2' })
    for (const n of ['new', 'human', 'message'] as const) h.svc.embedNotice(notice(n))
    await flush()
    expect(JSON.stringify(h.sent.map((s) => s.payload))).not.toContain('hunter2')
  })

  it('a day cap has no chat: it names the embed, with its own slot per embed and kind', async () => {
    const h = harness()
    h.svc.embedNotice(notice('cap', null))
    h.svc.embedNotice(notice('visitorCap', null))
    await flush()
    expect(h.sent.map((s) => [s.payload.chatId, s.payload.tag, s.payload.title])).toEqual([
      [null, 'embed:e1:cap', 'Docs reached its daily cap'],
      [null, 'embed:e1:visitorCap', 'A visitor hit their daily limit: Docs']
    ])
  })

  it('goes only to devices with Needs you on', async () => {
    const h = harness({ devices: [pushDev('p1'), pushDev('p2', { toggles: { ...DEFAULT_TOGGLES, waiting: false } })] })
    embedChat(h, 'w1')
    h.svc.embedNotice(notice('new'))
    await flush()
    expect(h.sent.map((s) => s.endpoint)).toEqual(['https://push.example/p1'])
  })

  it('a muted chat sends no push and no channel message; an unmuted one does', async () => {
    const t = target()
    const h = harness({ targets: [t] })
    embedChat(h, 'w1', { muted: true })
    embedChat(h, 'w2')
    h.svc.embedNotice(notice('new', 'w1'))
    h.svc.embedNotice(notice('human', 'w1'))
    await flush()
    expect(h.sent).toEqual([])
    expect(t.got).toEqual([])
    h.svc.embedNotice(notice('new', 'w2'))
    await flush()
    expect(h.sent.map((s) => s.payload.chatId)).toEqual(['w2'])
    expect(t.got.map((p) => p.title)).toEqual(['New website chat: Docs'])
  })

  it('is silent for the chat someone has on screen, and for a chat that is gone', async () => {
    const h = harness()
    embedChat(h, 'w1')
    h.presence.update('k1', h.report('d1', 'w1', true))
    h.svc.embedNotice(notice('message', 'w1'))
    h.svc.embedNotice(notice('new', 'gone'))
    await flush()
    expect(h.sent).toEqual([])
  })

  it('a visitor message tells at most once per chat per 2 minutes; another chat has its own window; a muted one does not use it up', async () => {
    const h = harness()
    embedChat(h, 'w1')
    embedChat(h, 'w2')
    h.svc.embedNotice(notice('message', 'w1'))
    h.svc.embedNotice(notice('message', 'w1'))
    h.svc.embedNotice(notice('message', 'w2'))
    await flush()
    expect(h.sent.map((s) => s.payload.chatId)).toEqual(['w1', 'w2'])
    h.advance(119_000)
    h.svc.embedNotice(notice('message', 'w1'))
    await flush()
    expect(h.sent).toHaveLength(2)
    h.advance(1_000)
    h.svc.embedNotice(notice('message', 'w1'))
    await flush()
    expect(h.sent.map((s) => s.payload.chatId)).toEqual(['w1', 'w2', 'w1'])
    // Muted: not told, and the window is not started by it.
    embedChat(h, 'w3', { muted: true })
    h.svc.embedNotice(notice('message', 'w3'))
    await flush()
    h.chats.set('w3', { ...h.chats.get('w3')!, muted: undefined })
    h.svc.embedNotice(notice('message', 'w3'))
    await flush()
    expect(h.sent.map((s) => s.payload.chatId)).toEqual(['w1', 'w2', 'w1', 'w3'])
  })

  it('new chats of one embed coalesce: one push per 5 minutes, then one that counts the rest', async () => {
    const h = harness()
    for (const id of ['w1', 'w2', 'w3']) embedChat(h, id)
    h.svc.embedNotice(notice('new', 'w1'))
    h.svc.embedNotice(notice('new', 'w2'))
    h.svc.embedNotice(notice('new', 'w3'))
    await flush()
    expect(h.sent.map((s) => s.payload.title)).toEqual(['New website chat: Docs'])
    h.advance(299_000)
    embedChat(h, 'w4')
    h.svc.embedNotice(notice('new', 'w4'))
    await flush()
    expect(h.sent).toHaveLength(1) // still in the window, counted
    h.advance(1_000)
    embedChat(h, 'w5')
    h.svc.embedNotice(notice('new', 'w5'))
    await flush()
    expect(h.sent.map((s) => s.payload.title)).toEqual(['New website chat: Docs', 'Docs: 4 new website chats'])
    expect(h.sent[1]!.payload.chatId).toBe('w5')
    // Another embed has its own window.
    h.svc.embedNotice({ notice: 'new', embedId: 'e2', embedName: 'Shop', chatId: 'w1' })
    await flush()
    expect(h.sent.at(-1)!.payload.title).toBe('New website chat: Shop')
  })

  it('person requests coalesce the same way, apart from new chats', async () => {
    const h = harness()
    for (const id of ['w1', 'w2', 'w3']) embedChat(h, id)
    h.svc.embedNotice(notice('human', 'w1'))
    h.svc.embedNotice(notice('new', 'w1'))
    h.svc.embedNotice(notice('human', 'w2'))
    await flush()
    expect(h.sent.map((s) => s.payload.title)).toEqual(['A visitor asked for a person: Docs', 'New website chat: Docs'])
    h.advance(300_000)
    h.svc.embedNotice(notice('human', 'w3'))
    await flush()
    expect(h.sent.at(-1)!.payload.title).toBe('Docs: 2 visitors asked for a person')
  })

  it("a flood of website notices never uses the budget of the owner's real pushes", async () => {
    const h = harness()
    for (let i = 0; i < 15; i++) {
      embedChat(h, `f${i}`)
      h.svc.embedNotice({ notice: 'new', embedId: `emb${i}`, embedName: `Site ${i}`, chatId: `f${i}` })
    }
    await flush()
    expect(h.sent.filter((s) => s.payload.kind === 'embed')).toHaveLength(10)
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    await flush()
    expect(h.sent.at(-1)!.payload.kind).toBe('replied')
  })

  it('a notice that reached no device starts no window, and a coalesced count includes it', async () => {
    const h = harness({ devices: [pushDev('p1', { toggles: { ...DEFAULT_TOGGLES, waiting: false } })] })
    embedChat(h, 'w1')
    embedChat(h, 'w2')
    h.svc.embedNotice(notice('message', 'w1'))
    h.svc.embedNotice(notice('new', 'w1'))
    await flush()
    expect(h.sent).toEqual([])
    h.store.list[0]!.toggles = DEFAULT_TOGGLES
    h.svc.embedNotice(notice('message', 'w1'))
    h.svc.embedNotice(notice('new', 'w2'))
    await flush()
    expect(h.sent.map((s) => s.payload.title)).toEqual(['Docs: new message from a visitor', 'Docs: 2 new website chats'])
  })

  it('a throw while listing the devices gives the window back: the next notice is not held for five minutes', async () => {
    const h = harness()
    embedChat(h, 'w1')
    h.store.failDevices = true
    h.svc.embedNotice(notice('new', 'w1'))
    await flush()
    expect(h.sent).toEqual([])
    h.store.failDevices = false
    h.svc.embedNotice(notice('new', 'w1'))
    await flush()
    expect(h.sent.map((s) => s.payload.title)).toEqual(['Docs: 2 new website chats'])
  })

  it("a visitor message does not use up a new chat's or a person request's window", async () => {
    const h = harness()
    embedChat(h, 'w1')
    h.svc.embedNotice(notice('message', 'w1'))
    h.svc.embedNotice(notice('human', 'w1'))
    await flush()
    expect(h.sent.map((s) => s.payload.title)).toEqual(['Docs: new message from a visitor', 'A visitor asked for a person: Docs'])
  })

  it('quiet hours hold it like any other news', async () => {
    const h = harness({ quietNow: async () => ({ start: 0, end: 5000 }) })
    embedChat(h, 'w1')
    h.svc.embedNotice(notice('new'))
    await flush()
    expect(h.sent).toEqual([])
  })

  it('a paired channel with Needs you on gets the same words', async () => {
    const t = target()
    const h = harness({ targets: [t] })
    embedChat(h, 'w1')
    h.svc.embedNotice(notice('human'))
    await flush()
    expect(t.got.map((p) => [p.kind, p.title])).toEqual([['embed', 'A visitor asked for a person: Docs']])
  })

  it("a visitor chat's turn ends send no replied or error notice, and its approvals none", async () => {
    const t = target()
    const h = harness({ devices: [pushDev('p1'), deskDev('d1')], targets: [t] })
    h.presence.update('k1', h.report('d1', null, false))
    embedChat(h, 'w1')
    h.svc.turnEnded({ chatId: 'w1', agent: 'helper', outcome: 'ok' })
    h.svc.turnEnded({ chatId: 'w1', agent: 'helper', outcome: 'error' })
    await flush()
    expect(h.sent).toEqual([])
    expect(h.shown).toEqual([])
    expect(t.got).toEqual([])
    h.svc.turnEnded({ chatId: 'c1', agent: 'news', outcome: 'ok' })
    await flush()
    expect(h.kinds()).toEqual(['replied'])
  })
})

describe('NotifyService: Night Shift chats', () => {
  const target = () => {
    const got: NotifyPayload[] = []
    const t: NotifyTarget & { got: NotifyPayload[] } = {
      id: 'channel:telegram',
      label: 'Telegram',
      got,
      toggles: async () => ({ ...DEFAULT_CHANNEL_TOGGLES, replied: true, waiting: true, error: true }),
      drives: () => false,
      send: async (p) => {
        got.push(p)
        return true
      }
    }
    return t
  }
  const turnEnd = (chatId: string, outcome: 'ok' | 'error') => ({ chatId, agent: 'news', outcome })

  it("a shift chat's replied, waiting and error reach no device and no target", async () => {
    const t = target()
    const h = harness({ devices: [pushDev('p1'), deskDev('d1')], targets: [t], inShift: (id) => id === 'c1' })
    h.presence.update('k1', h.report('d1', null, false))
    h.svc.turnEnded(turnEnd('c1', 'ok'))
    h.svc.turnEnded(turnEnd('c1', 'error'))
    h.svc.chatPush(approvals('c1', 1, 'news'))
    await flush()
    expect(h.sent).toEqual([])
    expect(h.shown).toEqual([])
    expect(t.got).toEqual([])
    expect(h.svc.state().pending).toEqual({ c1: 1 }) // bookkeeping runs as before
    // A chat outside the shift is not silenced by it.
    h.svc.turnEnded(turnEnd('c2', 'ok'))
    await flush()
    expect(h.kinds()).toEqual(['replied'])
    expect(t.got.map((p) => p.chatId)).toEqual(['c2'])
  })

  it('after inShift turns false the next reply is sent', async () => {
    let on = true
    const h = harness({ inShift: () => on })
    h.svc.turnEnded(turnEnd('c1', 'ok'))
    await flush()
    expect(h.sent).toEqual([])
    on = false
    h.svc.turnEnded(turnEnd('c1', 'ok'))
    await flush()
    expect(h.kinds()).toEqual(['replied'])
  })

  it("a shift chat's spend-cap notice is dropped, the shift's own (chatId null) still goes out", async () => {
    const t = target()
    const h = harness({ targets: [t], inShift: (id) => id === 'c1' })
    const cap = (chatId: string | null, tag: string) => ({ title: 'Cap', body: '$5 of $5', chatId, tag })
    h.svc.spendCap(cap('c1', 'cap:c1'))
    await flush()
    expect(h.sent).toEqual([])
    h.svc.spendCap(cap('c2', 'cap:c2'))
    h.svc.spendCap(cap(null, 'cap:shift'))
    await flush()
    expect(h.sent.map((s) => s.payload.tag).sort()).toEqual(['cap:c2', 'cap:shift'])
  })

  it('an event raised in a shift and held by presence is not sent when released after the shift ends', async () => {
    let on = true
    const h = harness({ inShift: () => on })
    h.presence.update('k1', h.report('d1', 'c1', true))
    h.setNow(2000) // after the look began, so the event is not already seen
    h.svc.turnEnded(turnEnd('c1', 'ok'))
    await flush()
    on = false // the report was filed while the user looked
    h.setNow(3000)
    h.presence.update('k1', h.report('d1', 'c1', false, 1500))
    await flush()
    expect(h.sent).toEqual([])
  })

  it('a reminder for a shift chat still goes out', async () => {
    const h = harness({ inShift: () => true })
    h.svc.reminder({
      id: 'r1',
      text: 'call Ali',
      at: 1000,
      target: { kind: 'chat', chatId: 'c1' },
      setBy: 'user',
      via: 'composer',
      createdAt: 1,
      firedAt: null,
      late: false,
      snoozes: 0,
      done: null,
      updatedAt: 1
    } as Reminder)
    await flush()
    expect(h.sent.map((s) => [s.payload.kind, s.payload.chatId])).toEqual([['reminder', 'c1']])
  })
})

describe('NotifyService: quiet hours window', () => {
  const WINDOW = { start: 500, end: 5000 }
  const inWindow = async () => WINDOW
  const target = (o: { followsQuiet?: boolean } = {}) => {
    const got: NotifyPayload[] = []
    const t: NotifyTarget & { got: NotifyPayload[] } = {
      id: 'channel:telegram',
      label: 'Telegram',
      got,
      toggles: async () => ({ ...DEFAULT_CHANNEL_TOGGLES, replied: true, waiting: true, error: true, workflow: true }),
      drives: () => false,
      send: async (p) => {
        got.push(p)
        return true
      },
      ...(o.followsQuiet === undefined ? {} : { followsQuiet: async () => o.followsQuiet! })
    }
    return t
  }
  const turnEnd = (chatId: string, outcome: 'ok' | 'error') => ({ chatId, agent: 'news', outcome })
  const reminder = {
    id: 'r1',
    text: 'call Ali',
    at: 1000,
    target: { kind: 'chat', chatId: 'c1' },
    setBy: 'user',
    via: 'composer',
    createdAt: 1,
    firedAt: null,
    late: false,
    snoozes: 0,
    done: null,
    updatedAt: 1
  } as Reminder

  it('inside the window a following device gets no replied', async () => {
    const h = harness({ devices: [pushDev('p1'), deskDev('d1')], quietNow: inWindow })
    h.presence.update('k1', h.report('d1', null, false))
    h.svc.turnEnded(turnEnd('c1', 'ok'))
    h.svc.turnEnded(turnEnd('c1', 'error'))
    h.svc.chatPush(approvals('c1', 1, 'news'))
    await flush()
    expect(h.sent).toEqual([])
    expect(h.shown).toEqual([])
    expect(h.svc.state().pending).toEqual({ c1: 1 }) // bookkeeping untouched
  })

  it('a device with quietHours false still gets it', async () => {
    const free: DeviceRecord = { ...pushDev('p2'), quietHours: false }
    const h = harness({ devices: [pushDev('p1'), free], quietNow: inWindow })
    h.svc.turnEnded(turnEnd('c1', 'ok'))
    await flush()
    expect(h.sent.map((s) => s.endpoint)).toEqual(['https://push.example/p2'])
  })

  it('a channel that follows quiet hours gets nothing inside the window, one with quietHours off still does', async () => {
    const follows = target({ followsQuiet: true })
    const implicit = target()
    const free = target({ followsQuiet: false })
    const h = harness({ devices: [], targets: [follows, implicit, free], quietNow: inWindow })
    h.svc.turnEnded(turnEnd('c1', 'ok'))
    await flush()
    expect(follows.got).toEqual([])
    expect(implicit.got).toEqual([]) // absent followsQuiet = follows
    expect(free.got.map((p) => p.kind)).toEqual(['replied'])
  })

  it('spend cap, workflow waiting and workflow failure are held inside the window', async () => {
    const t = target()
    const h = harness({ targets: [t], quietNow: inWindow })
    h.svc.spendCap({ title: 'Cap', body: '$5', chatId: null, tag: 'cap:1' })
    h.svc.workflowWaiting({ workflowId: 'w', runId: 'r', name: 'Flow' })
    h.svc.workflowFailed({ workflowId: 'w', runId: 'r', name: 'Flow' })
    await flush()
    expect(h.sent).toEqual([])
    expect(t.got).toEqual([])
  })

  it('reminder, workflow message and test pass inside the window', async () => {
    const t = target()
    const h = harness({ devices: [pushDev('p1')], targets: [t], quietNow: inWindow })
    h.svc.reminder(reminder)
    h.svc.workflowMessage({ workflowId: 'w', runId: 'r', title: 'Hello', body: 'b' })
    expect(await h.svc.test('p1')).toBe('sent')
    await flush()
    expect(h.kinds().sort()).toEqual(['reminder', 'test', 'workflow'])
    expect(t.got.map((p) => p.kind).sort()).toEqual(['reminder', 'workflow'])
  })

  it('disabled quiet hours block nothing', async () => {
    const t = target()
    const h = harness({ devices: [pushDev('p1')], targets: [t], quietNow: async () => null })
    h.svc.turnEnded(turnEnd('c1', 'ok'))
    await flush()
    expect(h.kinds()).toEqual(['replied'])
    expect(t.got.map((p) => p.kind)).toEqual(['replied'])
  })

  it('a held event released inside the window is not sent', async () => {
    let quiet = false
    const h = harness({ devices: [pushDev('p1'), deskDev('d1')], quietNow: async () => (quiet ? WINDOW : null) })
    h.presence.update('k1', h.report('d1', 'c1', true))
    h.setNow(2000)
    h.svc.turnEnded(turnEnd('c1', 'ok'))
    await flush()
    quiet = true // the window opened while the user looked
    h.setNow(3000)
    h.presence.update('k1', h.report('d1', 'c1', false, 1500))
    await flush()
    expect(h.sent).toEqual([])
    expect(h.shown).toEqual([])
  })

  it('a shift report filed inside the window is not pushed to devices or channels', async () => {
    const t = target()
    const h = harness({ devices: [pushDev('p1'), deskDev('d1')], targets: [t], quietNow: inWindow })
    h.presence.update('k1', h.report('d1', null, false))
    h.svc.shiftReport({ shiftId: 's1', title: 'Night Shift', body: '2 ready', report: async () => null })
    await flush()
    expect(h.sent).toEqual([])
    expect(h.shown).toEqual([])
    expect(t.got).toEqual([])
  })

  it('reads the window once per event, not per device or channel', async () => {
    let calls = 0
    const h = harness({
      devices: [pushDev('p1'), pushDev('p2'), pushDev('p3')],
      targets: [target(), target()],
      quietNow: async () => (calls++, WINDOW)
    })
    h.svc.turnEnded(turnEnd('c1', 'ok'))
    await flush()
    expect(calls).toBe(1)
  })

  it('a failing window read does not block delivery and logs only the code', async () => {
    const h = harness({
      quietNow: async () => {
        throw Object.assign(new Error('read /secret/path failed'), { code: 'EACCES' })
      }
    })
    h.svc.turnEnded(turnEnd('c1', 'ok'))
    await flush()
    expect(h.kinds()).toEqual(['replied'])
    expect(h.logs.some((l) => l.includes('EACCES'))).toBe(true)
    expect(h.logs.join('\n')).not.toContain('/secret/path')
  })
})

describe('NotifyService: quiet summary', () => {
  const W = { start: 500, end: 5000 }
  const SUMMARY = 'While you were away'
  const unread = (id: string, replyAt: number): QuietChat => ({ id, title: id, replyAt, seenAt: 100, routineErrored: false })
  const sources = (
    o: Partial<{
      chats: QuietChat[]
      cards: { chatId: string; since: number }[]
      reports: { id: string; at: number }[]
      built: NotifyShiftReport | null
      shiftChats: string[]
    }> = {}
  ) => {
    const calls = { built: 0, since: [] as number[] }
    const src: QuietSources & { calls: typeof calls } = {
      calls,
      chats: async () => o.chats ?? [{ id: 'c1', title: 'Fix login', routineErrored: false }, unread('c2', 2000)],
      cardQuestions: async () => o.cards ?? [],
      reports: async () => o.reports ?? [],
      shiftChats: async (since: number) => (calls.since.push(since), new Set(o.shiftChats ?? [])),
      shiftReport: async () => (calls.built++, o.built ?? null)
    }
    return src
  }
  const target = (o: { toggles?: Partial<ChannelNotifyToggles> | null; followsQuiet?: boolean; full?: boolean } = {}) => {
    const got: NotifyPayload[] = []
    const reports: NotifyShiftReport[] = []
    const t: NotifyTarget & { got: NotifyPayload[]; reports: NotifyShiftReport[] } = {
      id: 'channel:telegram',
      label: 'Telegram',
      got,
      reports,
      toggles: async () =>
        o.toggles === null ? null : { ...DEFAULT_CHANNEL_TOGGLES, waiting: true, replied: true, nightShift: true, ...o.toggles },
      drives: () => false,
      send: async (p) => {
        got.push(p)
        return true
      },
      ...(o.full ? { shiftReport: async (r: NotifyShiftReport) => (reports.push(r), true) } : {}),
      ...(o.followsQuiet === undefined ? {} : { followsQuiet: async () => o.followsQuiet! })
    }
    return t
  }

  it('quietEnded sends one quiet payload per following device', async () => {
    const h = harness({
      devices: [pushDev('p1'), { ...pushDev('p2'), quietHours: false }, deskDev('d1')],
      quietNow: async () => W,
      quiet: sources()
    })
    h.presence.update('k1', h.report('d1', null, false))
    h.setNow(1000)
    h.svc.chatPush(approvals('c1', 1, 'news'))
    await flush()
    // Held by quiet hours on p1; p2 does not follow them, so it was told at once.
    expect(h.sent.map((s) => [s.endpoint, s.payload.kind])).toEqual([['https://push.example/p2', 'waiting']])
    h.sent.length = 0
    h.setNow(5001)
    h.svc.quietEnded(W)
    await flush()
    expect(h.sent.map((s) => [s.endpoint, s.payload])).toEqual([
      [
        'https://push.example/p1',
        { v: 1, kind: 'quiet', tag: 'quiet:5000', chatId: 'c1', title: SUMMARY, at: 5001, body: '1 waiting · 1 reply' }
      ]
    ])
    const shown = h.shown.map((s) => s.e.payload as NotifyPayload)
    expect(shown.map((p) => [p.kind, p.chatId, p.body])).toEqual([['quiet', 'c1', '1 waiting · 1 reply']])
  })

  it("each device's counts follow its own toggles", async () => {
    const h = harness({ devices: [pushDev('p1', { toggles: { ...DEFAULT_TOGGLES, waiting: false } })], quiet: sources() })
    h.svc.chatPush(approvals('c1', 1, 'news'))
    await flush()
    h.sent.length = 0
    h.svc.quietEnded(W)
    await flush()
    expect(h.sent.map((s) => [s.payload.body, s.payload.chatId])).toEqual([['1 reply', 'c2']])
  })

  it('no summary when nobody follows', async () => {
    const t = target({ followsQuiet: false })
    const h = harness({ devices: [{ ...pushDev('p1'), quietHours: false }], targets: [t], quiet: sources() })
    h.svc.quietEnded(W)
    await flush()
    expect(h.sent).toEqual([])
    expect(t.got).toEqual([])
  })

  it('nothing when every count is zero', async () => {
    const t = target()
    const h = harness({ targets: [t], quiet: sources({ chats: [] }) })
    h.svc.quietEnded(W)
    await flush()
    expect(h.sent).toEqual([])
    expect(t.got).toEqual([])
  })

  it('card questions count as waiting, and a cleared approval does not', async () => {
    const h = harness({
      quiet: sources({
        chats: [
          { id: 'c1', title: 'a', routineErrored: false },
          { id: 'c3', title: 'b', routineErrored: false }
        ],
        cards: [{ chatId: 'c3', since: 800 }]
      })
    })
    h.svc.chatPush(approvals('c1', 1, 'news'))
    h.svc.chatPush(approvals('c1', 0, 'news'))
    await flush()
    h.sent.length = 0
    h.svc.quietEnded(W)
    await flush()
    expect(h.sent.map((s) => [s.payload.body, s.payload.chatId])).toEqual([['1 waiting', 'c3']])
  })

  it('the oldest waiting chat is the target, by when it rose', async () => {
    const h = harness({
      quiet: sources({
        chats: [
          { id: 'c1', title: 'a', routineErrored: false },
          { id: 'c2', title: 'b', routineErrored: false }
        ]
      })
    })
    h.setNow(1000)
    h.svc.chatPush(approvals('c2', 1, 'news'))
    await flush()
    h.setNow(2000)
    h.svc.chatPush(approvals('c1', 1, 'news'))
    h.svc.chatPush(approvals('c2', 2, 'news')) // a second card on c2 does not make it newer
    await flush()
    h.sent.length = 0
    h.svc.quietEnded(W)
    await flush()
    expect(h.sent.map((s) => s.payload.chatId)).toEqual(['c2'])
  })

  it('the report as the target opens its Inbox entry', async () => {
    const h = harness({ quiet: sources({ chats: [], reports: [{ id: 's1', at: 3000 }] }) })
    h.svc.quietEnded(W)
    await flush()
    expect(h.sent.map((s) => [s.payload.chatId, s.payload.message, s.payload.body])).toEqual([[null, 's1', 'Night Shift report ready']])
  })

  it('a channel with shiftReport gets the full report at the end', async () => {
    const built: NotifyShiftReport = { entry: { id: 's1' } as NotifyShiftReport['entry'], lines: [], url: null }
    const src = sources({ reports: [{ id: 's1', at: 3000 }], built })
    const full = target({ full: true })
    const plain = target()
    const h = harness({ devices: [pushDev('p1')], targets: [full, plain], quiet: src })
    h.svc.quietEnded(W)
    await flush()
    expect(full.reports).toEqual([built])
    expect(full.got.map((p) => [p.kind, p.body, p.chatId, p.message])).toEqual([['quiet', '1 reply', 'c2', undefined]])
    expect(plain.got.map((p) => [p.kind, p.body, p.message])).toEqual([['quiet', '1 reply · Night Shift report ready', 's1']])
    expect(h.sent.map((s) => s.payload.body)).toEqual(['1 reply · Night Shift report ready'])
    expect(src.calls.built).toBe(1)
  })

  it('a channel with only the report gets just the report; one that cannot build it gets the counts line', async () => {
    const built: NotifyShiftReport = { entry: { id: 's1' } as NotifyShiftReport['entry'], lines: [], url: null }
    const full = target({ full: true })
    const h = harness({ devices: [], targets: [full], quiet: sources({ chats: [], reports: [{ id: 's1', at: 3000 }], built }) })
    h.svc.quietEnded(W)
    await flush()
    expect(full.reports).toEqual([built])
    expect(full.got).toEqual([])
    const none = target({ full: true })
    const h2 = harness({ devices: [], targets: [none], quiet: sources({ chats: [], reports: [{ id: 's1', at: 3000 }], built: null }) })
    h2.svc.quietEnded(W)
    await flush()
    expect(none.reports).toEqual([])
    expect(none.got.map((p) => [p.body, p.message])).toEqual([['Night Shift report ready', 's1']])
  })

  it("a channel's counts follow its own toggles, and one that is not paired gets nothing", async () => {
    const off = target({ toggles: { replied: false, waiting: false, nightShift: false } })
    const unpaired = target({ toggles: null })
    const h = harness({ devices: [], targets: [off, unpaired], quiet: sources() })
    h.svc.chatPush(approvals('c1', 1, 'news'))
    await flush()
    h.svc.quietEnded(W)
    await flush()
    expect(off.got).toEqual([])
    expect(unpaired.got).toEqual([])
  })

  it('a muted or shift chat stays out of the summary', async () => {
    const h = harness({
      inShift: (id) => id === 'c2',
      quiet: sources({ chats: [{ id: 'c1', title: 'a', routineErrored: false, muted: true }, unread('c2', 2000)] })
    })
    h.svc.chatPush(approvals('c1', 1, 'news'))
    await flush()
    h.sent.length = 0
    h.svc.quietEnded(W)
    await flush()
    expect(h.sent).toEqual([])
  })

  it('the chats of a shift filed inside the window stay out: the report is the one thing', async () => {
    const src = sources({ chats: [unread('c1', 2000), unread('c2', 3000)], reports: [{ id: 's1', at: 4000 }], shiftChats: ['c1', 'c2'] })
    const h = harness({ quiet: src })
    h.svc.quietEnded(W)
    await flush()
    expect(h.sent.map((s) => [s.payload.body, s.payload.message])).toEqual([['Night Shift report ready', 's1']])
    expect(src.calls.since).toEqual([W.start])
  })

  it('a chat of a shift filed before the window counts normally', async () => {
    const h = harness({ quiet: sources({ chats: [unread('c1', 2000)], shiftChats: [] }) })
    h.svc.quietEnded(W)
    await flush()
    expect(h.sent.map((s) => [s.payload.body, s.payload.chatId])).toEqual([['1 reply', 'c1']])
  })

  it('without sources nothing is sent and nothing throws', async () => {
    const h = harness()
    h.svc.quietEnded(W)
    await flush()
    expect(h.sent).toEqual([])
  })
})

it('private notices hide titles while ordinary notices retain them', async () => {
  const h = harness()
  h.chats.get('c1')!.private = true
  h.chats.get('c1')!.title = 'private-notice-secret'
  h.chats.get('c2')!.title = 'ordinary-notice-text'
  h.svc.chatPush(approvals('c1', 1, 'news'))
  h.svc.chatPush(approvals('c2', 1, 'writer'))
  await flush()
  expect(JSON.stringify(h.sent)).not.toContain('private-notice-secret')
  expect(JSON.stringify(h.sent)).toContain('ordinary-notice-text')
  expect(h.sent.find((s) => s.payload.chatId === 'c1')?.payload).toMatchObject({ title: 'News' })
})
