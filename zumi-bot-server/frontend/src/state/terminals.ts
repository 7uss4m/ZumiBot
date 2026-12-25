import { sortTerminals, type TerminalInfo, type TerminalsAvailability, type TerminalState } from '@zumibot/shared/terminals'
import type { ChatMeta } from '@zumibot/shared/types'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'

/** What the Terminal view is asked to do on its next render: open a Run tab for a block, or show a Run tab. `key` makes each ask new. */
export type TerminalAsk = { chatId: string; key: number } & (
  { kind: 'run'; messageId: string; command: string } | { kind: 'focus'; id: string }
)

export interface TerminalTabs {
  chatId: string
  tabs: TerminalInfo[]
  activeId: string | null
}

export function tabsFromList(chatId: string, list: TerminalInfo[], prevActive: string | null): TerminalTabs {
  const tabs = sortTerminals(list)
  const kept = prevActive !== null && tabs.some((t) => t.id === prevActive)
  return { chatId, tabs, activeId: kept ? prevActive : (tabs[tabs.length - 1]?.id ?? null) }
}

/** Upsert keeping order. Another chat's event is ignored: the socket delivers every chat's changes. */
export function tabsAfterChanged(t: TerminalTabs, info: TerminalInfo): TerminalTabs {
  if (info.chatId !== t.chatId) return t
  const known = t.tabs.some((x) => x.id === info.id)
  const tabs = known ? t.tabs.map((x) => (x.id === info.id ? info : x)) : sortTerminals([...t.tabs, info])
  return { ...t, tabs, activeId: t.activeId ?? tabs[0]?.id ?? null }
}

/** The active tab moves to the right neighbour, else the left one. */
export function tabsAfterClose(t: TerminalTabs, id: string): TerminalTabs {
  const i = t.tabs.findIndex((x) => x.id === id)
  if (i < 0) return t
  const tabs = t.tabs.filter((x) => x.id !== id)
  if (t.activeId !== id) return { ...t, tabs }
  return { ...t, tabs, activeId: (tabs[i] ?? tabs[i - 1])?.id ?? null }
}

/**
 * The list has loaded and is empty, and the user opened the Terminal view for this chat (from the side panel's list): open the first
 * shell. Not on a chat switch under an open view, and not for an archived chat (a shell would unarchive it): those show the empty
 * state with a New terminal button.
 */
export function shouldAutoOpen(t: TerminalTabs, loaded: boolean, ask: { requested: boolean; archived: boolean }): boolean {
  return loaded && t.tabs.length === 0 && ask.requested && !ask.archived
}

/**
 * One-shot auto-open decision for a mounted panel: waits until the list has loaded, then settles once so closing tabs later
 * never opens a default shell behind the user's back.
 */
export function autoOpenStep(
  settled: boolean,
  t: TerminalTabs,
  loaded: boolean,
  ask: { requested: boolean; archived: boolean; opening: boolean }
): { settled: boolean; open: boolean } {
  if (settled || !loaded) return { settled, open: false }
  return { settled: true, open: !ask.opening && shouldAutoOpen(t, loaded, ask) }
}

/** After a reconnect every tab drawn in the panel asks for its screen again, in tab order. */
export function reattachIds(t: TerminalTabs, mounted: ReadonlySet<string>): string[] {
  return t.tabs.filter((x) => mounted.has(x.id)).map((x) => x.id)
}

export function terminalBadge(counts: Record<string, number>, chatId: string): boolean {
  return (counts[chatId] ?? 0) > 0
}

/**
 * The server can push `terminal:output` for a tab before that tab's attach response (with its
 * snapshot) arrives. Output is held from the attach call until the snapshot is drawn, so it
 * lands after the snapshot, not under it.
 */
export interface OutputGate {
  held: Map<string, string[]>
}

export function newOutputGate(): OutputGate {
  return { held: new Map() }
}

/** An attach/open for `id` is in flight: start holding. A second call keeps what is held. */
export function gateHold(g: OutputGate, id: string): void {
  if (!g.held.has(id)) g.held.set(id, [])
}

/** The data to write now, or null when it was held. */
export function gateData(g: OutputGate, id: string, data: string): string | null {
  const q = g.held.get(id)
  if (!q) return data
  q.push(data)
  return null
}

/** The snapshot is drawn: the held data in order ('' if none); later data passes through. */
export function gateRelease(g: OutputGate, id: string): string {
  const q = g.held.get(id)
  g.held.delete(id)
  return q ? q.join('') : ''
}

/**
 * The side panel's Open Terminal row: terminals available and on, and a chat the server gives one (not a workflow's Agent step, not Zumi Bot's
 * own chat; the server refuses both, so the row would only fail).
 */
export function terminalButtonShown(av: TerminalsAvailability | null, chat: Pick<ChatMeta, 'agentName' | 'workflow'>): boolean {
  return av !== null && av.available && av.enabled && !chat.workflow && chat.agentName !== ZUMI_BOT_NAME
}

/**
 * Whether a change event means the per-chat running counts moved. Title changes come with every prompt, so only a first sight
 * of an id or a running/ended flip refetches. `seen` is updated.
 */
export function refreshesCounts(seen: Map<string, TerminalState>, info: TerminalInfo): boolean {
  const before = seen.get(info.id)
  seen.set(info.id, info.state)
  return before !== info.state
}

const ENDED_REASON: Record<NonNullable<TerminalInfo['endedBy']>, string> = {
  user: 'closed',
  exit: 'exited',
  archive: 'chat archived',
  remove: 'chat removed',
  idle: 'idle',
  shutdown: 'server stopped',
  off: 'terminals turned off'
}

/** Why a shell is no longer running ("ended (exit 1)", "ended: idle"), or null while it runs. */
export function endedLabel(info: TerminalInfo): string | null {
  if (info.state !== 'ended') return null
  if (info.endedBy === 'exit') return info.exitCode === null ? 'ended' : `ended (exit ${info.exitCode})`
  return info.endedBy === null ? 'ended' : `ended: ${ENDED_REASON[info.endedBy]}`
}

export function tabLabel(info: TerminalInfo): string {
  const ended = endedLabel(info)
  return ended === null ? info.title : `${info.title} · ${ended}`
}

/** One attach at a time per tab: a newer request waits for the one in flight, and replaces any other that waits. */
export interface AttachQueue {
  running: Set<string>
  next: Map<string, () => Promise<void>>
}

export function newAttachQueue(): AttachQueue {
  return { running: new Set(), next: new Map() }
}

export function enqueueAttach(q: AttachQueue, id: string, job: () => Promise<void>): void {
  if (q.running.has(id)) {
    q.next.set(id, job)
    return
  }
  q.running.add(id)
  void (async () => {
    let current: (() => Promise<void>) | undefined = job
    while (current) {
      try {
        await current()
      } catch {
        // the job shows its own error; the next one still runs
      }
      current = q.next.get(id)
      q.next.delete(id)
    }
    q.running.delete(id)
  })()
}

/**
 * One attach job of a view. A job that runs after its view left must not attach (the view's detach is already sent, so nothing would
 * ever remove that watcher, and an idle shell would never end). A view that left while the attach was in flight detaches once it
 * answers. Null: no screen to draw.
 */
export async function attachIfMounted<T>(mounted: () => boolean, attach: () => Promise<T>, detach: () => void): Promise<T | null> {
  if (!mounted()) return null
  const r = await attach()
  if (mounted()) return r
  detach()
  return null
}

export interface TerminalColors {
  bg: string
  fg: string
  cursor: string
  selection: string
}

const ANSI_DARK = {
  black: '#1b1f27',
  red: '#f07178',
  green: '#7fd962',
  yellow: '#e6c260',
  blue: '#6ea1ff',
  magenta: '#c792ea',
  cyan: '#56d4dd',
  white: '#c9d1d9',
  brightBlack: '#5c6370',
  brightRed: '#ff8e94',
  brightGreen: '#9be683',
  brightYellow: '#f5d77a',
  brightBlue: '#8db5ff',
  brightMagenta: '#dcaaf5',
  brightCyan: '#7ae3ea',
  brightWhite: '#ffffff'
}
const ANSI_LIGHT = {
  black: '#24292f',
  red: '#c62828',
  green: '#1b7c2b',
  yellow: '#8f5f00',
  blue: '#1d4ed8',
  magenta: '#8250df',
  cyan: '#0b7285',
  white: '#6e7781',
  brightBlack: '#57606a',
  brightRed: '#a40e26',
  brightGreen: '#116329',
  brightYellow: '#6f4a00',
  brightBlue: '#0550ae',
  brightMagenta: '#6639ba',
  brightCyan: '#1b7c83',
  brightWhite: '#24292f'
}

/** xterm's theme: the page's own surface, text and accent, over an ANSI palette that keeps contrast in the theme showing. */
export function terminalTheme(dark: boolean, c: TerminalColors) {
  return {
    ...(dark ? ANSI_DARK : ANSI_LIGHT),
    background: c.bg,
    foreground: c.fg,
    cursor: c.cursor,
    cursorAccent: c.bg,
    selectionBackground: c.selection
  }
}
