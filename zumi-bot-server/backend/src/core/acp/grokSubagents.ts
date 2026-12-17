import type { RunEvent } from '../chat/streamParser'
import { AcpEventMapper, SUBAGENT_ROW } from './acpEvents'
import type { AcpToolCall } from './acpTools'

// Grok Build's subagents as the dispatch events Claude's stream gives (docs/architecture/dispatched-agents.md). Grok sends no
// standard ACP for them: a `spawn_subagent` call in the parent's session, `subagent_spawned`/`subagent_finished` notices of its
// own, and the child's work as ordinary updates under the child's session id. Pure: the runner feeds it and delivers what it
// returns. A session no notice named is never read.

/** The notification method Grok's own notices come on. */
export const GROK_NOTICE = '_x.ai/session_notification'

const NO_REPORT = 'The subagent finished without a report.'
const CUT_OFF = 'The subagent was cut off before it reported.'
const UNFINISHED = 'The tool did not finish.'

type Obj = Record<string, any>
const obj = (v: unknown): Obj | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null)
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)

type ToolResult = Extract<RunEvent, { kind: 'toolResult' }>

interface Spawn {
  session: string // the session that made the call
  callId: string
  description: string | null
  child: Child | null
  // A background spawn's call ends at once ("started"); its result waits for the subagent's own end.
  held: ToolResult | null
  ended: boolean
}
interface Child {
  session: string
  parent: string // the session that started it
  n: number
  name: string
  type: string | null
  description: string | null
  spawn: Spawn | null
  mapper: AcpEventMapper
  calls: Set<string>
  open: Set<string>
  end: { ok: boolean; report: string | null; error: string | null; detail: Obj } | null
}

// The report without the two blocks Grok adds for its own model (the subagent's id, how to resume it).
const stripped = (s: string): string => s.replace(/\s*<subagent_(meta|result)>[\s\S]*$/, '').trim()

export class GrokSubagents {
  private readonly spawns: Spawn[] = []
  private readonly children = new Map<string, Child>()
  private count = 0

  constructor(
    private readonly o: {
      /** A mode a subagent's session reports; the runner refuses one that skips approvals, as for the main session. */
      onMode: (id: string) => void
      /** Whether Stop was pressed: what ends after it was stopped, not failed. */
      stopped: () => boolean
    }
  ) {}

  /** Whether the session is one a notice named as a subagent of this run. */
  owns(session: unknown): session is string {
    return typeof session === 'string' && this.children.has(session)
  }

  /** The subagent's name for its approval cards. */
  nameOf(session: string): string {
    return this.children.get(session)?.name ?? ''
  }

  /** Grok repeats a subagent's edit (its diff only) in the parent's session; that is no call of the parent. */
  echo(update: unknown): boolean {
    const id = str(obj(update)?.toolCallId)
    if (id === null) return false
    for (const c of this.children.values()) if (c.calls.has(id)) return true
    return false
  }

  /** The main session's mapped events: an Agent row is remembered, and a background one's result is held. */
  main(session: string, events: RunEvent[]): RunEvent[] {
    return this.route(session, events)
  }

  /** One of Grok's notices. Anything but a subagent's start or end gives nothing. */
  notice(main: string, update: unknown): RunEvent[] {
    const u = obj(update)
    const session = str(u?.child_session_id)
    if (!u || session === null || session === main) return []
    if (u.sessionUpdate === 'subagent_spawned') {
      const parent = str(u.parent_session_id)
      if (parent === null || (parent !== main && !this.children.has(parent))) return []
      // Known and ended: the agent took that conversation up again, as a new dispatch.
      if (this.children.get(session)?.end === null) return []
      const type = str(u.subagent_type)
      const description = str(u.description)
      this.children.set(session, {
        session,
        parent,
        n: ++this.count,
        name: (description ?? type ?? 'subagent').slice(0, 200),
        type,
        description,
        spawn: null,
        mapper: new AcpEventMapper({ onMode: this.o.onMode, subagents: true }),
        calls: new Set(),
        open: new Set(),
        end: null
      })
      return []
    }
    if (u.sessionUpdate !== 'subagent_finished') return []
    const child = this.children.get(session)
    if (!child || child.end) return []
    const out = this.link(child, null)
    const ok = u.status === 'completed'
    child.end = {
      ok,
      report: str(u.output),
      error: str(u.error),
      // Grok says 0 tokens for what it did not count.
      detail: { totalTokens: num(u.tokens_used) || null, totalToolUseCount: num(u.tool_calls), totalDurationMs: num(u.duration_ms) }
    }
    out.push(...this.close(child, ok ? 'completed' : 'failed', !ok && this.o.stopped()))
    return out
  }

  /** A `session/update` of a subagent's session. */
  update(session: string, update: unknown): RunEvent[] {
    const child = this.children.get(session)
    const u = obj(update)
    if (!child || !u) return []
    // The first line is the prompt it got, and names the call that started it.
    const out = this.link(child, u.sessionUpdate === 'user_message_chunk' ? str(obj(u._meta)?.taskCallId) : null)
    const id = str(u.toolCallId)
    if (id !== null) child.calls.add(id)
    return [...out, ...this.route(session, child.mapper.update(u))]
  }

  /** A subagent's permission request: its row first, as the main thread's. */
  show(session: string, callId: string, request: AcpToolCall): RunEvent[] {
    const child = this.children.get(session)
    if (!child) return []
    const out = this.link(child, null)
    child.calls.add(callId)
    return [...out, ...this.route(session, child.mapper.show(callId, request))]
  }

  toolCall(session: string, callId: string): AcpToolCall | undefined {
    return this.children.get(session)?.mapper.toolCall(callId)
  }

  /** A subagent's call as the rest of ZumiBot knows it. */
  callId(session: string, callId: string): string {
    const child = this.children.get(session)
    return child ? `s${child.n}:${callId}` : callId
  }

  /** The turn is over, and every subagent with it: the process ends. Innermost first, so a parent's row closes last. */
  turnEnd(): RunEvent[] {
    const out: RunEvent[] = []
    for (const child of [...this.children.values()].reverse()) {
      if (child.end) continue
      out.push(...this.link(child, null))
      child.end = { ok: false, report: null, error: CUT_OFF, detail: {} }
      out.push(...this.close(child, 'interrupted', true))
      const s = child.spawn
      // A foreground spawn's call never ended either.
      if (s && !s.ended) out.push(...this.route(s.session, [{ kind: 'toolResult', toolUseId: s.callId, content: CUT_OFF, isError: true }]))
    }
    return out
  }

  // Ties a subagent to the call that started it: by the call's id when the child's first line names it, else by its
  // description, else to the only call still without one. A wrong guess could only swap two rows' steps; a card is named from
  // the notice itself.
  private link(child: Child, callId: string | null): RunEvent[] {
    if (child.spawn) return []
    const free = this.spawns.filter((s) => s.session === child.parent && s.child === null && !s.ended)
    const spawn =
      (callId !== null ? free.find((s) => s.callId === callId) : undefined) ??
      free.find((s) => s.description !== null && s.description === child.description) ??
      (free.length === 1 ? free[0] : undefined)
    if (!spawn) return []
    child.spawn = spawn
    spawn.child = child
    return [
      {
        kind: 'taskStarted',
        toolUseId: this.callId(spawn.session, spawn.callId),
        taskId: child.session,
        description: child.description,
        subagentType: child.type,
        prompt: null
      }
    ]
  }

  // Ends what the subagent left open, then its own entry, and lets a held result go.
  private close(child: Child, status: string, cut: boolean): RunEvent[] {
    const out = this.route(child.session, child.mapper.turnEnd())
    for (const id of [...child.open])
      out.push(...this.route(child.session, [{ kind: 'toolResult', toolUseId: id, content: UNFINISHED, isError: true }]))
    const s = child.spawn
    if (!s) return out
    const toolUseId = this.callId(s.session, s.callId)
    const d = child.end?.detail ?? {}
    out.push(
      {
        kind: 'taskProgress',
        toolUseId,
        description: null,
        tokens: d.totalTokens ?? null,
        toolUses: d.totalToolUseCount ?? null,
        durationMs: d.totalDurationMs ?? null
      },
      {
        kind: 'taskUpdated',
        taskId: child.session,
        status,
        endTime: null,
        ...(cut ? { cut: this.o.stopped() ? ('stopped' as const) : (true as const) } : {})
      }
    )
    const held = s.held
    s.held = null
    if (held) out.push(...this.route(s.session, [held]))
    return out
  }

  // A session's own events, as the events of the thread it is: the main one's as they are, a subagent's under its Agent row.
  private route(session: string, events: RunEvent[]): RunEvent[] {
    const out: RunEvent[] = []
    for (let e of events) {
      if (e.kind === 'toolUse' && e.name === SUBAGENT_ROW) {
        this.spawns.push({
          session,
          callId: e.id,
          description: str(obj(e.input)?.description),
          child: null,
          held: null,
          ended: false
        })
      } else if (e.kind === 'toolResult') {
        const id = e.toolUseId
        const spawn = this.spawns.find((s) => s.session === session && s.callId === id && !s.ended)
        if (spawn) {
          for (const c of this.children.values()) if (c.parent === session && !spawn.child) out.push(...this.link(c, null))
          if (spawn.child && !spawn.child.end && !e.isError) {
            spawn.held = e
            continue
          }
          spawn.ended = true
          e = reported(e, spawn.child)
        }
      }
      const child = this.children.get(session)
      out.push(...(child ? this.under(child, e) : [e]))
    }
    return out
  }

  private under(child: Child, e: RunEvent): RunEvent[] {
    if (e.kind === 'toolUse') child.open.add(e.id)
    else if (e.kind === 'toolResult') child.open.delete(e.toolUseId)
    // The task events already name their row in full.
    if (e.kind.startsWith('sub') || e.kind.startsWith('task')) return [e]
    const s = child.spawn
    if (!s) return [] // no row to show it under
    const parent = this.callId(s.session, s.callId)
    switch (e.kind) {
      case 'assistantText':
        return [{ kind: 'subText', parent, text: e.text }]
      case 'toolUse':
        return [
          {
            kind: 'subToolUse',
            parent,
            id: this.callId(child.session, e.id),
            name: e.name,
            input: e.input,
            subagent: child.type ?? child.name
          }
        ]
      case 'toolResult':
        return [
          {
            kind: 'subToolResult',
            parent,
            toolUseId: this.callId(child.session, e.toolUseId),
            content: e.content,
            isError: e.isError,
            ...(e.detail === undefined ? {} : { detail: e.detail })
          }
        ]
      default:
        return [] // its deltas, thoughts and context size are not the chat's
    }
  }
}

/** The spawn's result as its row and the panel show it: the report alone, with the totals Grok counted. */
function reported(e: ToolResult, child: Child | null): ToolResult {
  const end = child?.end
  if (!end) return { ...e, content: stripped(e.content) }
  const isError = e.isError || !end.ok
  if (isError) return { ...e, content: end.error ?? (stripped(e.content) || CUT_OFF), isError, detail: end.detail }
  const report = end.report ?? null
  return { ...e, content: report ?? NO_REPORT, detail: { ...end.detail, ...(report !== null ? { content: report } : {}) } }
}
