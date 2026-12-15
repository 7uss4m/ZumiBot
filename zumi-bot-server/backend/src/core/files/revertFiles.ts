import { randomUUID } from 'node:crypto'
import { listChatFiles } from '@zumibot/shared/chatFiles'
import { RESTORE_REFUSALS } from '@zumibot/shared/fileRestore'
import { revertPlan, type RevertPreview, type RevertPreviewRow, type RevertResult } from '@zumibot/shared/fileRevert'
import type { FileChange } from '@zumibot/shared/files'
import { applyPlan, claimChat, diskMatches, revertChange, type RestoreDeps } from './restoreFile'

export { revertChange }
export type { RevertPreview, RevertPreviewRow, RevertResult }

/**
 * Computes what reverting from `fromItemId` would touch, checking each file on disk under a chat claim so "changed
 * since" shows in the preview against a still disk.
 */
export async function previewRevert(d: RestoreDeps, chatId: string, fromItemId: string): Promise<RevertPreview> {
  const lock = claimChat(d, chatId)
  try {
    const meta = await d.chat(chatId)
    if (!meta) throw new Error(`Chat not found: ${chatId}`)
    if (meta.inFlight) throw new Error(RESTORE_REFUSALS.running)
    const items = await d.items(chatId)
    const list = listChatFiles(items, meta.cwd, d.home, d.claudeDir)
    const plan = revertPlan(items, list, fromItemId)
    if (!plan) throw new Error(RESTORE_REFUSALS.gone)

    const rows: RevertPreviewRow[] = []
    for (const row of plan.rows) {
      if (row.plan === null) {
        rows.push({ ...row, status: 'skip', reason: RESTORE_REFUSALS[row.refused ?? 'gone'] })
        continue
      }
      if (!(await diskMatches(d.readFile, row.path, row.plan.expect))) {
        rows.push({ ...row, status: 'skip', reason: RESTORE_REFUSALS.changed })
        continue
      }
      // Only a created file still present on disk goes to Trash; one already absent is a no-op revert.
      const status = 'remove' in row.plan.put && 'id' in row.plan.expect ? 'trash' : 'revert'
      rows.push({ ...row, status })
    }
    return { rows, laterReplies: plan.laterReplies, ranCommands: plan.ranCommands, askedAgents: plan.askedAgents }
  } finally {
    lock.release()
  }
}

/**
 * Reverts the selected files in the server's own plan from `fromItemId`, skipping files changed since and recording
 * one `reverted` notice carrying every written or trashed change so later reverts chain.
 */
export async function revertFiles(d: RestoreDeps, chatId: string, fromItemId: string, paths: string[]): Promise<RevertResult> {
  const lock = claimChat(d, chatId)
  try {
    const meta = await d.chat(chatId)
    if (!meta) throw new Error(`Chat not found: ${chatId}`)
    if (meta.inFlight) throw new Error(RESTORE_REFUSALS.running)
    const items = await d.items(chatId)
    const list = listChatFiles(items, meta.cwd, d.home, d.claudeDir)
    const plan = revertPlan(items, list, fromItemId)
    if (!plan) throw new Error(RESTORE_REFUSALS.gone)

    // Client paths only filter the server's own plan so no caller-supplied path ever reaches disk I/O.
    const wanted = new Set(paths)
    const selected = plan.rows.filter((r) => wanted.has(r.path))
    const now = (d.now ?? Date.now)()
    const newId = d.newId ?? randomUUID

    let written = 0
    let trashed = 0
    const skipped: { path: string; reason: string }[] = []
    const changes: FileChange[] = []
    const shown: string[] = []

    for (const row of selected) {
      if (row.plan === null) {
        skipped.push({ path: row.path, reason: RESTORE_REFUSALS[row.refused ?? 'gone'] })
        continue
      }
      const res = await applyPlan(d, chatId, row.path, row.plan)
      if ('skipped' in res) {
        skipped.push({ path: row.path, reason: RESTORE_REFUSALS[res.skipped] })
      } else if (res.done === 'written') {
        written++
        changes.push(revertChange(row.path, row.plan, 'written', now, newId()))
        shown.push(row.shown)
      } else if (res.done === 'trashed') {
        trashed++
        changes.push(revertChange(row.path, row.plan, 'trashed', now, newId()))
        shown.push(row.shown)
      }
    }

    const total = written + trashed
    if (total > 0) {
      const noun = total === 1 ? 'file' : 'files'
      const target = fromItemId === '*' ? 'before all changes' : 'before this reply'
      const suffix = skipped.length > 0 ? ` ${skipped.length} skipped.` : ''
      await d.record(chatId, {
        type: 'notice',
        id: newId(),
        kind: 'reverted',
        text: `Reverted ${total} ${noun} to ${target}.${suffix}`,
        ts: now,
        changes,
        shown
      })
    }

    return { written, trashed, skipped }
  } finally {
    lock.release()
  }
}
