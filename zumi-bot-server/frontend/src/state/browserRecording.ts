import type { BrowserRecordMessage, BrowserStatus, VaultFillField } from '@zumibot/shared/browser'
import {
  actionText,
  ASK_LABEL_MAX,
  GRAB_NAME_RE,
  recordingBlockers,
  RECORDING_TEXT_MAX,
  type BrowserAction,
  type BrowserRecording
} from '@zumibot/shared/browserRecording'
import { FILL_FIELDS, type VaultListItem } from '@zumibot/shared/vault'

/** Teach by demo, the panel's side: the review of a stored recording (pure edits) and the live recording's state. */

export type ReviewStep = { action: BrowserAction; text: string; blocker?: string }

export const MISSING_ITEM = 'Vault item missing'

export const VAULT_LOCKED = 'Vault locked'

// null: the list is unknown (loading, locked, unreadable), so a name shows as an ellipsis and nothing is called missing.
const nameOf =
  (items: readonly VaultListItem[] | null) =>
  (id: string): string | null =>
    items === null ? '…' : (items.find((i) => i.id === id)?.name ?? null)

/**
 * One row per step: the words the list shows, and what keeps it from replaying (the first blocker's reason). `items` null means
 * the vault list could not be read (yet): the missing-item check needs a real list, so it is skipped rather than failing every fill.
 */
export function reviewOf(steps: BrowserAction[], items: readonly VaultListItem[] | null): ReviewStep[] {
  const name = nameOf(items)
  const why = new Map(recordingBlockers(steps).map((b) => [b.index, b.reason]))
  return steps.map((action, i) => {
    // A deleted vault item would fail the replay, so it blocks like an unmapped fill.
    const blocker =
      why.get(i) ??
      (items !== null && action.op === 'fill' && action.item !== null && name(action.item) === null ? MISSING_ITEM : undefined)
    return { action, text: actionText(action, name), ...(blocker ? { blocker } : {}) }
  })
}

/** `items` is the vault list once it is known: a deleted item then blocks too. Without it there is nothing to compare with. */
export function canMake(steps: BrowserAction[], items?: readonly VaultListItem[] | null): boolean {
  return items ? reviewOf(steps, items).every((r) => !r.blocker) : recordingBlockers(steps).length === 0
}

/** Why Make workflow step waits on the vault: a step names an item and the list is unknown (still loading, or `problem`). */
export function vaultBlocker(steps: BrowserAction[], items: readonly VaultListItem[] | null, problem: string | null): string | null {
  if (items !== null || !steps.some((s) => s.op === 'fill' && s.item !== null)) return null
  return problem ?? 'Reading the vault…'
}

const replaceAt = (steps: BrowserAction[], index: number, next: BrowserAction): BrowserAction[] =>
  steps.map((s, i) => (i === index ? next : s))
const asked = (steps: BrowserAction[], skip: number): string[] =>
  steps.flatMap((s, i) => (i !== skip && (s.op === 'type' || s.op === 'open') && s.ask ? [s.ask] : []))

// "Value N", N counting the other asked steps; skips a label already taken (a step removed in between).
function defaultAsk(steps: BrowserAction[], index: number): string {
  const used = asked(steps, index)
  let n = used.length + 1
  while (used.includes(`Value ${n}`)) n++
  return `Value ${n}`
}

/** Marks a `type` or `open` step's value as asked each run. null clears it; a blank label takes the default. Other steps: unchanged. */
export function setAsk(steps: BrowserAction[], index: number, label: string | null): BrowserAction[] {
  const step = steps[index]
  if (!step || (step.op !== 'type' && step.op !== 'open')) return steps
  const { ask: _old, ...rest } = step
  if (label === null) return replaceAt(steps, index, rest)
  const wanted = label.trim().slice(0, ASK_LABEL_MAX) || defaultAsk(steps, index)
  // Two inputs of one workflow cannot share a name.
  if (asked(steps, index).includes(wanted)) return steps
  return replaceAt(steps, index, { ...rest, ask: wanted })
}

/** Why `label` cannot name this step's input, or null. */
export const askLabelError = (steps: BrowserAction[], index: number, label: string): string | null =>
  label.trim() !== '' && asked(steps, index).includes(label.trim().slice(0, ASK_LABEL_MAX)) ? 'Another step already uses this label.' : null

/** A `fill`'s vault item; an empty id puts it back to "pick one". */
export function setItem(steps: BrowserAction[], index: number, item: string): BrowserAction[] {
  const step = steps[index]
  return step?.op === 'fill' ? replaceAt(steps, index, { ...step, item: item === '' ? null : item }) : steps
}

export function removeStep(steps: BrowserAction[], index: number): BrowserAction[] {
  return index >= 0 && index < steps.length ? steps.filter((_, i) => i !== index) : steps
}

/** The literal text of a `type` step (the ask label stays). */
export function editText(steps: BrowserAction[], index: number, text: string): BrowserAction[] {
  const step = steps[index]
  return step?.op === 'type' ? replaceAt(steps, index, { ...step, text: text.slice(0, RECORDING_TEXT_MAX) }) : steps
}

export function grabNameError(steps: BrowserAction[], index: number, name: string): string | null {
  if (!GRAB_NAME_RE.test(name)) return 'Use lowercase letters, digits and underscores, starting with a letter (32 at most).'
  return steps.some((s, i) => i !== index && s.op === 'grab' && s.name === name) ? 'Another grab already uses this name.' : null
}

export function renameGrab(steps: BrowserAction[], index: number, name: string): BrowserAction[] {
  const step = steps[index]
  return step?.op === 'grab' && grabNameError(steps, index, name) === null ? replaceAt(steps, index, { ...step, name }) : steps
}

/** Items the agent may use whose kind has the field; what a `fill`'s picker offers. */
export const pickableItems = (field: VaultFillField, items: readonly VaultListItem[], agent: string): VaultListItem[] =>
  items.filter((i) => FILL_FIELDS[i.kind].includes(field) && i.agents.includes(agent))

export type PickerOption = { id: string; label: string; stale: boolean }

/** The picker's choices; the item a step already holds stays listed when it is no longer granted (a deleted one is not). */
export function pickerOptions(
  field: VaultFillField,
  current: string | null,
  items: readonly VaultListItem[],
  agent: string
): PickerOption[] {
  const out = pickableItems(field, items, agent).map((i) => ({ id: i.id, label: i.name, stale: false }))
  const held = current === null || out.some((o) => o.id === current) ? undefined : items.find((i) => i.id === current)
  return held ? [...out, { id: held.id, label: held.name, stale: true }] : out
}

/** Record again for one workflow step: the review's Make replaces that step's actions. `workflowId` is null for a workflow not saved yet. */
export type ReplaceMode = { workflowId: string | null; stepId: string; agent: string }

/** The draft Make workflow step leaves in Zumi Bot's composer. Zumi Bot reads the recording by this id. */
export const makeWorkflowDraft = (title: string, id: string): string =>
  `Make a workflow from my browser recording "${title}" (recording ${id}).`

/** One save at a time, only the newest of the edits that arrived meanwhile; `flush` waits for the disk before Make workflow step. */
export function createSaveQueue<T>(save: (value: T) => Promise<void>, onError?: (error: unknown) => void) {
  let waiting: { value: T } | null = null
  let running: Promise<void> | null = null
  const drain = async (): Promise<void> => {
    while (waiting) {
      const { value } = waiting
      waiting = null
      try {
        await save(value)
      } catch (error) {
        onError?.(error)
      }
    }
    running = null
  }
  return {
    push(value: T): void {
      waiting = { value }
      if (!running) running = drain()
    },
    async flush(): Promise<void> {
      while (running) await running
    }
  }
}

export type RecordingEnd = 'stopped' | 'control' | 'restart' | 'full' | 'lost'
export interface RecordingView {
  on: boolean
  // Record asked, the server has not said `on` yet
  pending: boolean
  // The one-shot Grab tool is armed
  grab: boolean
  steps: BrowserAction[]
  // Why the last recording ended, until the next starts or its review is closed
  ended: RecordingEnd | null
  // The stored recording under review, keyed by its id (a stale `saved` can arrive while a new recording is on)
  review: { id: string; steps: BrowserAction[] } | null
}
export const initialRecording: RecordingView = { on: false, pending: false, grab: false, steps: [], ended: null, review: null }

export type RecordingEvent =
  | { type: 'pending' | 'failed' | 'lost' | 'closeReview' | 'reset' }
  | { type: 'message'; message: BrowserRecordMessage }
  | { type: 'status'; status: BrowserStatus | null }
  | { type: 'edit'; steps: BrowserAction[] }
  | { type: 'open'; id: string; steps: BrowserAction[] }

const lost = (s: RecordingView): RecordingView => ({ ...s, on: false, pending: false, grab: false, ended: 'lost' })

export function reduceRecording(s: RecordingView, e: RecordingEvent): RecordingView {
  switch (e.type) {
    case 'pending':
      return { ...s, pending: true, grab: false, steps: [], ended: null }
    case 'failed':
      return s.pending ? { ...s, pending: false } : s
    case 'message': {
      const m = e.message
      if (m.state === 'saved') return m.recordingId ? { ...s, review: { id: m.recordingId, steps: m.steps } } : s
      // After a loss nothing brings Recording back: the server's late `on` is the recording it already ended.
      if (m.state === 'on')
        return s.on || s.pending ? { ...s, on: true, pending: false, steps: m.steps, grab: m.grab === true, ended: null } : s
      return s.pending && !s.on ? s : { ...s, on: false, pending: false, grab: false, steps: m.steps, ended: m.reason ?? 'stopped' }
    }
    // A dropped message must not leave "Recording" showing: control gone, a restart or a dead socket means it is over.
    case 'status':
      return s.on && (!e.status || e.status.control !== 'you' || e.status.state !== 'ready') ? lost(s) : s
    case 'lost':
      return s.on || s.pending ? lost(s) : s
    case 'edit':
      return s.review ? { ...s, review: { ...s.review, steps: e.steps } } : s
    // Recent recordings: a stored one opens the same review a `saved` does. Never over a live recording, whose review comes next.
    case 'open':
      return s.on || s.pending ? s : { ...s, review: { id: e.id, steps: e.steps }, ended: null, steps: [] }
    case 'closeReview':
      return s.on || s.pending ? { ...s, review: null } : { ...s, review: null, ended: null, steps: [] }
    case 'reset':
      return initialRecording
  }
}

export const recordingChip = (steps: number): string => `Recording · ${steps} ${steps === 1 ? 'step' : 'steps'}`

export type RecentRecording = { id: string; title: string; when: string; steps: number }

const DAY_MS = 24 * 60 * 60 * 1000
const startOfDay = (at: number): number => {
  const d = new Date(at)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}
const clock = (at: number): string => new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

/** When a recording was made, as the Recent recordings list shows it: today and yesterday with the time, else the date. */
export function recordingWhen(at: number, now: number): string {
  const days = Math.round((startOfDay(now) - startOfDay(at)) / DAY_MS)
  if (days <= 0) return `Today ${clock(at)}`
  if (days === 1) return `Yesterday ${clock(at)}`
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear()
  return new Date(at).toLocaleDateString(
    undefined,
    sameYear ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' }
  )
}

export const UNTITLED_RECORDING = 'Untitled recording'

/**
 * This agent's stored recordings, newest first, for reopening one whose review never came (a dropped connection, a closed panel).
 * Sorted here too: the store's order is only a promise of the API.
 */
export function recentRecordings(list: readonly BrowserRecording[], agent: string, now: number): RecentRecording[] {
  return list
    .filter((r) => r.agent === agent)
    .sort((a, b) => b.createdAt - a.createdAt)
    .map((r) => ({ id: r.id, title: r.title.trim() || UNTITLED_RECORDING, when: recordingWhen(r.createdAt, now), steps: r.steps.length }))
}

export const recentStepCount = (steps: number): string => `${steps} ${steps === 1 ? 'step' : 'steps'}`
