import type { SwitchEngine } from '@zumibot/shared/engine'
import { CONTINUE_TEXT, engineReturnDue } from '@zumibot/shared/engineSwitch'
import { lastTurn, limitStop, resumeTime } from '@zumibot/shared/limitResume'
import type { ChatMeta, ChatPush, EngineReturn } from '@zumibot/shared/types'
import { CHAT_BUSY, NOT_WAITING } from './limitResumes'
import type { ChatStore } from '../store/chatStore'

type MetaPatch = Partial<Omit<ChatMeta, 'id' | 'updatedAt'>>

export interface ContinueOnDeps {
  store: Pick<ChatStore, 'get' | 'loadItems' | 'patchInPlace'>
  push(p: ChatPush): void
  isRunning(chatId: string): boolean
  continueNow(chatId: string): Promise<void>
  now(): number
}

/**
 * Continue on `target`, on this chat: that engine from the next turn. `at` is when a later turn may run on Claude again.
 * The current session is cleared so that turn reseeds from the history, including a limit that stopped the first turn
 * before Claude saved a session. Null when this chat already runs on `target` or is a room.
 */
export function switchPatch(cur: ChatMeta, target: SwitchEngine, at: number | undefined): MetaPatch | null {
  if (cur.group || cur.engine === target) return null
  // `once`: the turn this button starts stays on `target`, even when the reset time is already past.
  const back: EngineReturn = { once: true, ...(at !== undefined ? { at } : {}) }
  return {
    engine: target,
    engineReturn: back,
    sessionId: null,
    sessionEngine: undefined,
    next: { seed: true },
    context: undefined
  }
}

/**
 * The continue could not start, and the turn on `target` has not started either (`once` still set). Puts the chat's
 * engine and session back as they were before the button (Claude's, or the engine it had moved to), so the button can be
 * tried again. Null once that turn has started, or the chat is no longer this switch.
 */
export function undoSwitch(cur: ChatMeta, src: ChatMeta, target: SwitchEngine): MetaPatch | null {
  if (cur.group || !cur.engineReturn?.once || cur.engine !== target) return null
  return {
    engine: src.engine,
    engineReturn: src.engineReturn,
    sessionId: src.sessionId,
    sessionEngine: src.sessionEngine,
    next: src.next,
    context: src.context
  }
}

/**
 * The turn the button started has reached `inFlight`. Drops `once` and stays on the engine it moved to. Null when there
 * is no hold. A failure before the turn starts leaves `once`, so the retry stays there too.
 */
export function holdPatch(cur: ChatMeta): MetaPatch | null {
  const back = cur.engineReturn
  if (!back?.once || cur.group || cur.engine === undefined) return null
  return { engineReturn: { ...(back.at !== undefined ? { at: back.at } : {}) } }
}

/**
 * The first turn after the saved limit time runs on Claude again, reseeded from the chat's history so the other engine's
 * replies are part of it. While `once` is set, or before `at`, or with no `at`, the chat stays where it moved.
 */
export function engineReturnPatch(cur: ChatMeta, now: number): MetaPatch | null {
  if (!engineReturnDue(cur, now)) return null
  return {
    engine: undefined,
    engineReturn: undefined,
    sessionId: null,
    sessionEngine: undefined,
    next: { seed: true },
    context: undefined
  }
}

/**
 * When a switch from this chat may return to Claude. A chat already moved keeps its return time (Claude's reset), so moving
 * on to another engine never changes when it comes back. Otherwise the wait's time, or the reset the last turn's limit named.
 */
async function returnAt(d: ContinueOnDeps, src: ChatMeta): Promise<number | undefined> {
  if (src.engine !== undefined) return src.engineReturn?.at
  if (src.resume) return src.resume.at
  const turn = lastTurn(await d.store.loadItems(src.id))
  const limits = turn ? limitStop(turn.items) : null
  return limits ? resumeTime(limits, d.now()) : undefined
}

/**
 * Continue on `target` for one chat: switch, then send the waiting limit's continue. The handler only checks the chat may
 * go (`continueRefusal`) and calls this. A busy chat is refused before the write. If the continue then finds the chat busy
 * and the turn on `target` has not started, the switch is undone. A wait that already ended leaves the switch.
 */
export async function continueOn(d: ContinueOnDeps, src: ChatMeta, target: SwitchEngine): Promise<ChatMeta> {
  if (src.inFlight || src.compacting || d.isRunning(src.id)) throw new Error(CHAT_BUSY)
  const at = await returnAt(d, src)
  const meta = await d.store.patchInPlace(src.id, (cur) => switchPatch(cur, target, at))
  if (!meta) throw new Error(CONTINUE_TEXT.already(target))
  d.push({ chatId: meta.id, kind: 'meta', meta })
  if (src.resume && src.pause === undefined) {
    try {
      await d.continueNow(src.id)
    } catch (e) {
      if (e instanceof Error && e.message === CHAT_BUSY) {
        const back = await d.store.patchInPlace(src.id, (cur) => undoSwitch(cur, src, target))
        if (back) d.push({ chatId: src.id, kind: 'meta', meta: back })
        throw e
      }
      if (e instanceof Error && e.message === NOT_WAITING) return (await d.store.get(src.id)) ?? meta
      throw e
    }
  }
  return (await d.store.get(src.id)) ?? meta
}
