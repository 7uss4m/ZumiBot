import { RESTORE_REFUSALS } from '@zumibot/shared/fileRestore'
import type { ReplyRevertState, RevertPreview, RevertPreviewRow, RevertResult } from '@zumibot/shared/fileRevert'

export const commandsLine = "This run also ran commands or tools whose changes can't be reverted here."

export function askedLine(name: string): string {
  return `This reply asked ${name}; its changes can't be reverted here.`
}

/** Paths initially ticked in the dialog: all non-skip rows, optionally narrowed to a Files-panel selection. */
export function initialSelection(p: RevertPreview, only?: ReadonlySet<string>): Set<string> {
  const out = new Set<string>()
  for (const row of p.rows) {
    if (row.status === 'skip') continue
    if (only !== undefined && !only.has(row.path)) continue
    out.add(row.path)
  }
  return out
}

export function confirmLabel(n: number): string {
  return n === 1 ? 'Revert 1 file' : `Revert ${n} files`
}

export function dialogTitle(fromItemId: string): string {
  return fromItemId === '*' ? 'Revert to before all changes?' : 'Revert to before this reply?'
}

export function laterLine(n: number): string | null {
  if (n <= 0) return null
  return n === 1 ? 'Includes 1 later reply.' : `Includes ${n} later replies.`
}

export interface RevertActionView {
  label: string
  disabled: boolean
  tip?: string
}

/** Message-menu label and disabled state for a reply's revert state; null hides the item. */
export function revertAction(state: ReplyRevertState, inFlight: boolean): RevertActionView | null {
  if (state === 'none') return null
  if (state === 'reverted') return { label: 'Reverted', disabled: true }
  const label = state === 'revertToHere' ? 'Revert to here' : 'Revert'
  return inFlight ? { label, disabled: true, tip: RESTORE_REFUSALS.running } : { label, disabled: false }
}

export function rowStatusText(row: Pick<RevertPreviewRow, 'status' | 'reason'>): string {
  if (row.status === 'trash') return 'goes to Trash (was created)'
  if (row.status === 'skip') return row.reason ? `skipped: ${row.reason}` : 'skipped'
  return 'will revert'
}

/** Revertable rows first, then skipped rows, keeping each group's relative order. */
export function orderedPreviewRows(rows: readonly RevertPreviewRow[]): RevertPreviewRow[] {
  const active: RevertPreviewRow[] = []
  const skipped: RevertPreviewRow[] = []
  for (const row of rows) {
    if (row.status === 'skip') skipped.push(row)
    else active.push(row)
  }
  return [...active, ...skipped]
}

export function togglePath(selected: ReadonlySet<string>, path: string): Set<string> {
  const next = new Set(selected)
  if (next.has(path)) next.delete(path)
  else next.add(path)
  return next
}

/** Toast summary after confirming a revert. */
export function revertToastText(result: RevertResult): string {
  const total = result.written + result.trashed
  const noun = total === 1 ? 'file' : 'files'
  const suffix = result.skipped.length > 0 ? ` ${result.skipped.length} skipped.` : ''
  return `Reverted ${total} ${noun}.${suffix}`
}
