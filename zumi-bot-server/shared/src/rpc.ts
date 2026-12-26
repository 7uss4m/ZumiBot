import type { SideQuestion } from './btw'
import type { ChatConflictMap } from './conflicts'
import type { TurnCost } from './missionControl'
import type { TurnEta } from './turnEta'
import type { NotifyClear, NotifyPayload } from './notify'
import type { PeersView } from './peers'
import type { WebPickView } from './webPick'
import type { RoutinesSnapshot } from './routines'
import type { SectionList, SidebarLayout } from './sidebarLayout'
import type { TerminalInfo } from './terminals'
import type { UpdateStatus } from './update'
import type { GuestPush } from './invite'
import type { AgentRename, WirePush } from './types'
import type { VoiceStatus } from './voice'
import type { LiveVoiceState } from './liveVoice'
import type { WorkflowsSnapshot } from './workflows'

export type RpcRequest = { id: number; method: string; args: unknown[] }
export type RpcResponse = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string }
/** What a guest socket gets: its own push, an items list numbered by the guest feed (never the owner's numbering). */
export type GuestWire = Exclude<GuestPush, { kind: 'items' }> | Extract<WirePush, { kind: 'items' }>
export type RpcEvent =
  | { event: 'webtab:begin'; payload: { key: string; agent: string } }
  | { event: 'webtab:command'; payload: { key: string; id: string; command: import('./webTab').TabCommand } }
  | { event: 'webtab:end'; payload: { key: string } }
  | { event: 'previews:changed'; payload: { chatId: string } }
  | { event: 'guest:push'; payload: GuestWire } // only over /guest/ws, only for a chat in the invite's scope
  | { event: 'btw:changed'; payload: { chatId: string; entry: SideQuestion } }
  | { event: 'chats:push'; payload: WirePush }
  | { event: 'chats:turnEta'; payload: TurnEta }
  | { event: 'chats:turnCost'; payload: TurnCost }
  | { event: 'chats:conflicts'; payload: ChatConflictMap } // worktree chats editing overlapping files; pushed only when changed
  | { event: 'chats:tour'; payload: { chatId: string } } // a diff tour started or ended: an open Changes panel refetches
  | { event: 'agents:changed'; payload: AgentRename[] }
  | { event: 'sidebar:changed'; payload: SidebarLayout }
  | { event: 'sections:changed'; payload: { list: SectionList; layout: SidebarLayout } } // the Routines or Workflows column's sections
  | { event: 'welcome:changed'; payload: { digest: import('./welcomeBack').WelcomeDigest | null } } // the Welcome back card was made or dismissed: every tab shows or drops it
  | { event: 'app:suggestedReplies'; payload: { on: boolean } } // the Suggested replies switch changed: every tab shows or hides them at once
  | { event: 'app:uiPrefs'; payload: Partial<import('./uiPrefs').UiPrefs> } // snow, undo send or time left changed: every page follows at once
  | { event: 'approvals:changed'; payload: { agent: string } }
  | { event: 'memory:changed'; payload: { agent: string } }
  | { event: 'todos:changed'; payload: { rev: number } } // the board changed (also at an unchanged rev: a task's own change)
  | { event: 'dispatch:changed'; payload: { chatId: string } }
  | { event: 'processes:changed'; payload: { chatId: string; running: number } }
  | { event: 'processes:output'; payload: { chatId: string; id: string; to: number } }
  | { event: 'terminal:output'; payload: { id: string; data: string } } // per connection (sendTo), only to a watcher of that terminal
  | { event: 'terminal:reattach'; payload: { id: string } } // per connection: too far behind, attach again for a fresh screen
  | { event: 'terminal:changed'; payload: { chatId: string; info: TerminalInfo } } // every tab: state and title, never output
  | { event: 'picks:changed'; payload: { chatId: string } } // a picked element's after-shot moved on: an open Changes panel refetches
  | { event: 'routines:changed'; payload: RoutinesSnapshot }
  | { event: 'workflows:changed'; payload: WorkflowsSnapshot }
  | { event: 'inbox:changed'; payload: Record<string, never> } // no text: the tab refetches
  | { event: 'recordings:changed'; payload: Record<string, never> } // no steps: the tab refetches
  | { event: 'coach:changed'; payload: Record<string, never> } // no text: the tab refetches
  | { event: 'autoskill:changed'; payload: Record<string, never> } // no text: the tab refetches
  | { event: 'ratings:changed'; payload: { chatId: string } } // no text: the tab refetches that chat
  | { event: 'twin:changed'; payload: Record<string, never> } // the twin's settings, examples or decisions changed: the Twin page refetches
  | { event: 'whiteboard:changed'; payload: { chatId: string } } // no board content: the tab refetches that chat
  | { event: 'autopilot:changed'; payload: Record<string, never> } // no text: the tab reads autopilot:list
  | { event: 'reminders:changed'; payload: Record<string, never> } // no text: the tab refetches
  | { event: 'remembering:changed'; payload: Record<string, never> } // no text: the tab refetches remembering:get
  | { event: 'invites:changed'; payload: null } // an invite was created, revoked or spent: the owner's list refetches (spend: at most once a second)
  | { event: 'usage:changed'; payload: { chatId: string | null } }
  | { event: 'voice:changed'; payload: VoiceStatus }
  | { event: 'liveVoice:state'; payload: LiveVoiceState }
  | { event: 'vault:changed'; payload: null }
  | { event: 'update:changed'; payload: UpdateStatus } // the check, a download or the last result changed; never the token
  | { event: 'audit:changed'; payload: Record<string, never> } // new records: an open Audit page offers to load them
  | { event: 'extensions:changed'; payload: null } // a server, plugin, skill or hook was written: refetch the loadout
  | { event: 'connectors:changed'; payload: null } // a switch, the switch-over or the catalog's servers changed: refetch
  | { event: 'channels:changed'; payload: null } // a channel's token, pairing, state or switches changed: Settings › Channels refetches
  | { event: 'teleport:progress'; payload: import('./teleport').TeleportProgress } // a chat on its way to or from a paired server
  | { event: 'webpick:changed'; payload: WebPickView } // a Chrome was paired or removed: no token, hash or code in it
  | { event: 'peers:changed'; payload: PeersView } // a paired server was added, changed or removed: no token, hash or code in it
  | { event: 'nightShift:changed'; payload: Record<string, never> } // the switches, a shift or its queue changed: the panel refetches
  | { event: 'miniapps:changed'; payload: Record<string, never> } // pinned apps changed: open tabs refetch miniapps:list
  | { event: 'miniapps:dataChanged'; payload: { id: string; updatedAt: number | null } } // a pinned app's data feed changed or cleared
  | { event: 'miniapps:sharesChanged'; payload: { appId: string } } // a shared-app link was made, revoked, paused or resumed
  | { event: 'notify:show'; payload: NotifyPayload }
  | { event: 'notify:clear'; payload: NotifyClear }
  | { event: 'desktops:cursor'; payload: import('./desktop').DesktopCursor } // an agent's pointer on the user's own screen (Local mode)
/**
 * Answered by the hub itself, before any handler and even while draining: the client sends it to learn whether the socket is
 * still alive when the browser gives no sign (a phone waking up, a network change on a half-open connection).
 */
export const PING_METHOD = 'rpc:ping'
/** Close code the server sends when the session is gone; the client must not reconnect. */
export const CLOSE_SIGNED_OUT = 4401
