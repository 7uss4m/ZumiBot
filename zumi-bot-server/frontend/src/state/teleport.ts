import { displayName } from '@zumibot/shared/frontmatter'
import {
  isLocked,
  TELEPORT_PROBLEMS,
  type CheckKind,
  type CheckLine,
  type TeleportCheck,
  type TeleportMark,
  type TeleportProgress,
  type TeleportTarget
} from '@zumibot/shared/teleport'
import type { ChatMeta } from '@zumibot/shared/types'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import { peerChatUrl } from './agentAsk'
import { formatBytes } from './diagnostics'

// Moving a chat to a paired server and back (docs/architecture/teleport.md): what its dialog, bar and chips say.

/** What the dialog is open for: sending the chat away, or fetching one that is away. */
export type TeleportMode = 'move' | 'back'

type Step = Extract<TeleportProgress, { step: unknown }>
export type Progresses = Readonly<Record<string, Step>>

/** The dialog's machine: `there` is where the chat goes. A name in a line is another machine's word, shown as text. */
const LINES: Record<CheckKind, (there: string, names: string[]) => string> = {
  noRepo: (t) => `${t} has no copy of this repository. Clone it there, or type its folder.`,
  newerThere: (t) => `${t} has newer messages in its own copy of this chat.`,
  runningThere: (t) => `This chat is running on ${t}.`,
  version: (t) => `${t} runs a different ZumiBot version. Update both.`,
  disk: (t) => `${t} does not have enough free disk space.`,
  noAgent: (t, n) => `${t} has no agent named ${n.map(displayName).join(', ')}. The chat can be read there, but not continued.`,
  agentBroken: (t, n) => `The agent ${n.map(displayName).join(', ')} does not load on ${t}.`,
  noCli: (t) => `The program this agent runs on is not installed on ${t}.`,
  signedOut: (t) => `The program this agent runs on is signed out on ${t}.`,
  program: (t, n) => `Not installed on ${t}: ${n.join(', ')}.`,
  vaultItem: (t, n) => `Vault items this agent cannot use on ${t}: ${n.join(', ')}.`,
  mcpServer: (t, n) => `MCP servers missing on ${t}: ${n.join(', ')}.`,
  skill: (t, n) => `Skills missing on ${t}: ${n.join(', ')}.`,
  modules: (t) => `Installed packages (node_modules) are missing on ${t}.`,
  lfs: () => 'Git LFS files do not travel. Only their pointers do.',
  submodule: () => 'Changes inside submodules do not travel.',
  nestedRepo: () => 'Git repositories inside this folder do not travel.',
  history: () => 'The agent starts a new session and reads this chat’s visible messages first.',
  filesStay: () => 'This folder is not a git repository, so its files stay where they are. Only the chat moves.',
  processes: (_t, n) =>
    n[0] === '1' ? 'One running process or terminal will be stopped.' : `${n[0] ?? 'Some'} running processes and terminals will be stopped.`
}

const upperFirst = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)

/** One sentence per kind, in the order the check gave them, with every name of that kind in it. */
export function checkSentences(lines: readonly CheckLine[], there: string): { kind: CheckKind; text: string }[] {
  const names = new Map<CheckKind, string[]>()
  for (const l of lines) names.set(l.kind, [...(names.get(l.kind) ?? []), ...(l.name === undefined ? [] : [l.name])])
  return [...names].map(([kind, n]) => ({ kind, text: upperFirst(LINES[kind](there, n)) }))
}

/** Why a server cannot be picked now, or ''. */
export function targetNote(t: TeleportTarget): string {
  switch (t.state) {
    case 'ok':
      return ''
    case 'unreachable':
      return 'can’t be reached'
    case 'revoked':
      return 'removed this server'
    case 'version':
      return 'needs an update'
  }
}

/** The server the dialog starts on: where the chat came from, else the first one that answers. */
export function firstTarget(targets: readonly TeleportTarget[], mark: TeleportMark | undefined): TeleportTarget | null {
  const from = targets.find((t) => t.id === mark?.peer.id && t.dir === mark.peer.dir)
  return from ?? targets.find((t) => t.state === 'ok') ?? targets[0] ?? null
}

export const targetKey = (t: Pick<TeleportTarget, 'id' | 'dir'>): string => `${t.dir}:${t.id}`

export type CheckState = { state: 'checking' } | { state: 'failed'; error: string } | { state: 'done'; check: TeleportCheck }

/** A blocked or unfinished check cannot be moved past. */
export const canMove = (c: CheckState): boolean => c.state === 'done' && c.check.blocks.length === 0

export function moveLabel(mode: TeleportMode, busy: boolean, pending: boolean): string {
  if (busy) return mode === 'back' ? 'Starting…' : 'Moving…'
  if (mode === 'back') return 'Bring back'
  return pending ? 'Move when it is online' : 'Move'
}

/** What the dialog says of a passed check. */
export function readyText(check: TeleportCheck, there: string): string {
  if (check.pending) return `${there} collects the chat itself, and checks what is missing there then. Keep ZumiBot running there.`
  return `Ready to move, about ${formatBytes(check.bytes)}.`
}

/** The bar in the composer's place while the chat cannot be used here; null when it can. */
export interface TeleportBarView {
  text: string
  /** 0 to 1; null: a step whose length is not known. Absent: nothing is on its way. */
  progress?: number | null
  /** The chat on the server that has it. */
  href: string | null
  bringBack: boolean
  cancel: boolean
  unlock: boolean
}

const share = (p: Step): number | null => (p.done !== undefined && p.total ? Math.min(1, p.done / p.total) : null)

export function teleportBar(chat: Pick<ChatMeta, 'id' | 'teleport'>, step: Step | undefined): TeleportBarView | null {
  const mark = chat.teleport
  if (!mark || !isLocked(chat)) return null
  const who = mark.peer.label
  const base = { href: null, bringBack: false, cancel: false, unlock: false }
  if (mark.state === 'unsure') return { ...base, text: `Checking whether ${who} has this chat…`, progress: null, unlock: true }
  if (mark.state === 'moving') {
    // The other server collects it: it tells its own page how far it is, not this one.
    if (mark.peer.dir === 'in') return { ...base, text: `Moving to ${who}…`, progress: null, unlock: true }
    if (!step) return { ...base, text: `Moving to ${who}…`, progress: null, cancel: true }
    if (step.step === 'packing') return { ...base, text: 'Packing the chat and its changes…', progress: null, cancel: true }
    if (step.step === 'sending') return { ...base, text: `Sending to ${who}…`, progress: share(step), cancel: true }
    return { ...base, text: `Setting up on ${who}…`, progress: null }
  }
  if (step) {
    if (step.step === 'packing') return { ...base, text: `Packing on ${who}…`, progress: null, cancel: true }
    if (step.step === 'placing') return { ...base, text: 'Setting up here…', progress: null }
    return { ...base, text: `Receiving from ${who}…`, progress: share(step), cancel: true }
  }
  if (mark.peer.dir === 'in')
    return { ...base, text: `This chat is on ${who}. To bring it back, open it there and choose Move to another server.`, unlock: true }
  return {
    text: `This chat is on ${who}.`,
    href: mark.peer.url === null ? null : peerChatUrl(mark.peer.url, chat.id),
    bringBack: true,
    cancel: false,
    unlock: true
  }
}

/** The line over the composer of a chat waiting to be collected; it is still usable here. */
export function offerLine(mark: TeleportMark | undefined): { text: string; problem: boolean } | null {
  if (mark?.state !== 'offered') return null
  if (mark.problem) return { text: `Not moved to ${mark.peer.label}. ${TELEPORT_PROBLEMS[mark.problem]}`, problem: true }
  return { text: `Moves to ${mark.peer.label} when it is online`, problem: false }
}

/** "from PC" on a chat that came from another server. */
export const cameFrom = (mark: TeleportMark | undefined): string | null => (mark?.state === 'here' ? `from ${mark.peer.label}` : null)

/** A sidebar row's mark: where a chat that is not usable here is. */
export function awayLabel(mark: TeleportMark | undefined): { label: string; title: string } | null {
  if (mark?.state === 'away' || mark?.state === 'unsure') return { label: mark.peer.label, title: `On ${mark.peer.label}` }
  if (mark?.state === 'moving') return { label: mark.peer.label, title: `Moving to ${mark.peer.label}` }
  return null
}

/** Whether the chat's menu offers the dialog, and for what. */
export function teleportMode(chat: ChatMeta): TeleportMode | null {
  if (chat.group || chat.asked || chat.embed || chat.agentName === ZUMI_BOT_NAME) return null
  if (chat.teleport?.state === 'away') return chat.teleport.peer.dir === 'out' ? 'back' : null
  return isLocked(chat) || chat.teleport?.state === 'offered' ? null : 'move'
}

/** The steps under way, by chat, after one event. */
export function withProgress(all: Progresses, e: TeleportProgress): Progresses {
  if (!('end' in e)) return { ...all, [e.chatId]: e }
  if (!(e.chatId in all)) return all
  const { [e.chatId]: _over, ...rest } = all
  return rest
}

/** What the chat shows after a move that did not happen; one the user stopped needs no word. */
export const endError = (e: TeleportProgress): string | null =>
  'end' in e && e.problem && e.problem !== 'cancelled' ? TELEPORT_PROBLEMS[e.problem] : null

export const unlockMessage = (label: string): string =>
  `Use this only if ${label} is gone for good. Anything done there since the chat left is not here, and if ${label} comes back there will be two versions of this chat.`
