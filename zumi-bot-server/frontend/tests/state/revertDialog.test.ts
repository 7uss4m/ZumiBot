import { describe, expect, it } from 'vitest'
import { RESTORE_REFUSALS } from '@zumibot/shared/fileRestore'
import type { RevertPreview, RevertPreviewRow } from '@zumibot/shared/fileRevert'
import {
  askedLine,
  commandsLine,
  confirmLabel,
  dialogTitle,
  initialSelection,
  laterLine,
  orderedPreviewRows,
  revertAction,
  revertToastText,
  rowStatusText,
  togglePath
} from '../../src/state/revertDialog'

const row = (path: string, status: RevertPreviewRow['status'], o: Partial<RevertPreviewRow> = {}): RevertPreviewRow => ({
  path,
  shown: path.replace(/^\/w\//, ''),
  plan: status === 'skip' ? null : { expect: { id: 'a1' }, put: status === 'trash' ? { remove: true } : { id: 'b0' } },
  fromId: 's1',
  toId: 's1',
  status,
  ...o
})

const preview = (rows: RevertPreviewRow[], o: Partial<RevertPreview> = {}): RevertPreview => ({
  rows,
  laterReplies: 0,
  ranCommands: false,
  askedAgents: [],
  ...o
})

describe('initialSelection', () => {
  it('selects all non-skip paths by default', () => {
    const p = preview([row('/w/a.ts', 'revert'), row('/w/b.ts', 'trash'), row('/w/c.ts', 'skip', { reason: RESTORE_REFUSALS.changed })])
    expect([...initialSelection(p)]).toEqual(['/w/a.ts', '/w/b.ts'])
  })

  it('intersects with an explicit initial set while still excluding skipped rows', () => {
    const p = preview([row('/w/a.ts', 'revert'), row('/w/b.ts', 'trash'), row('/w/c.ts', 'skip', { reason: RESTORE_REFUSALS.changed })])
    expect([...initialSelection(p, new Set(['/w/a.ts', '/w/c.ts']))]).toEqual(['/w/a.ts'])
  })
})

describe('confirmLabel', () => {
  it('uses singular for 1 and plural otherwise', () => {
    expect(confirmLabel(0)).toBe('Revert 0 files')
    expect(confirmLabel(1)).toBe('Revert 1 file')
    expect(confirmLabel(3)).toBe('Revert 3 files')
  })
})

describe('dialogTitle', () => {
  it('distinguishes a reply revert from reverting all changes', () => {
    expect(dialogTitle('msg-1')).toBe('Revert to before this reply?')
    expect(dialogTitle('*')).toBe('Revert to before all changes?')
  })
})

describe('laterLine', () => {
  it('returns null at 0 and pluralizes later replies', () => {
    expect(laterLine(0)).toBeNull()
    expect(laterLine(1)).toBe('Includes 1 later reply.')
    expect(laterLine(2)).toBe('Includes 2 later replies.')
  })
})

describe('warning copy', () => {
  it('exposes the exact commands and asked-agent lines', () => {
    expect(commandsLine).toBe("This run also ran commands or tools whose changes can't be reverted here.")
    expect(askedLine('reviewer')).toBe("This reply asked reviewer; its changes can't be reverted here.")
  })
})

describe('revertAction', () => {
  it('maps ReplyRevertState and inFlight to label, disabled, and running tooltip', () => {
    expect(revertAction('none', false)).toBeNull()
    expect(revertAction('none', true)).toBeNull()
    expect(revertAction('revert', false)).toEqual({ label: 'Revert', disabled: false })
    expect(revertAction('revert', true)).toEqual({ label: 'Revert', disabled: true, tip: RESTORE_REFUSALS.running })
    expect(revertAction('revertToHere', false)).toEqual({ label: 'Revert to here', disabled: false })
    expect(revertAction('revertToHere', true)).toEqual({
      label: 'Revert to here',
      disabled: true,
      tip: RESTORE_REFUSALS.running
    })
    expect(revertAction('reverted', false)).toEqual({ label: 'Reverted', disabled: true })
    expect(revertAction('reverted', true)).toEqual({ label: 'Reverted', disabled: true })
  })
})

describe('rowStatusText and orderedPreviewRows', () => {
  it('formats status text for revert, trash, and skip rows', () => {
    expect(rowStatusText(row('/w/a.ts', 'revert'))).toBe('will revert')
    expect(rowStatusText(row('/w/b.ts', 'trash'))).toBe('goes to Trash (was created)')
    expect(rowStatusText(row('/w/c.ts', 'skip', { reason: RESTORE_REFUSALS.changed }))).toBe(`skipped: ${RESTORE_REFUSALS.changed}`)
  })

  it('groups revertable rows ahead of skipped rows while preserving order', () => {
    const rows = [
      row('/w/skip1.ts', 'skip', { reason: RESTORE_REFUSALS.changed }),
      row('/w/a.ts', 'revert'),
      row('/w/skip2.ts', 'skip', { reason: RESTORE_REFUSALS.noBefore }),
      row('/w/b.ts', 'trash')
    ]
    expect(orderedPreviewRows(rows).map((r) => r.path)).toEqual(['/w/a.ts', '/w/b.ts', '/w/skip1.ts', '/w/skip2.ts'])
  })
})

describe('togglePath', () => {
  it('returns a new set with the path toggled', () => {
    const a = new Set(['/w/a.ts'])
    expect([...togglePath(a, '/w/b.ts')]).toEqual(['/w/a.ts', '/w/b.ts'])
    expect([...togglePath(a, '/w/a.ts')]).toEqual([])
    expect([...a]).toEqual(['/w/a.ts'])
  })
})

describe('revertToastText', () => {
  it('formats reverted count and optional skipped suffix', () => {
    expect(revertToastText({ written: 1, trashed: 0, skipped: [] })).toBe('Reverted 1 file.')
    expect(revertToastText({ written: 2, trashed: 1, skipped: [] })).toBe('Reverted 3 files.')
    expect(revertToastText({ written: 1, trashed: 1, skipped: [{ path: '/w/c.ts', reason: RESTORE_REFUSALS.changed }] })).toBe(
      'Reverted 2 files. 1 skipped.'
    )
    expect(revertToastText({ written: 0, trashed: 0, skipped: [{ path: '/w/c.ts', reason: RESTORE_REFUSALS.changed }] })).toBe(
      'Reverted 0 files. 1 skipped.'
    )
  })
})
