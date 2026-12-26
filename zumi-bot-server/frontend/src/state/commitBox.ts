import type { GitArea, GitChangedFile, GitChangeKind } from '@zumibot/shared/types'

// The Changes panel's groups, its discard question and the commit message kept per chat, as VS Code's Source Control has them.

/** One row: a file staged and then edited again has two. `area` null: a conflict, or the Since start list, which has no groups. */
export interface ChangeRow {
  key: string
  file: GitChangedFile
  area: GitArea | null
  kind: GitChangeKind
  added: number | null
  removed: number | null
}
export interface ChangeGroup {
  id: 'merge' | 'index' | 'work'
  label: string
  rows: ChangeRow[]
}

const plain = (file: GitChangedFile): ChangeRow => ({
  key: `:${file.path}`,
  file,
  area: null,
  kind: file.kind,
  added: file.added,
  removed: file.removed
})

export const flatRows = (files: readonly GitChangedFile[]): ChangeRow[] => files.map(plain)

/** Merge Changes, Staged Changes and Changes, each only when it has files. */
export function changeGroups(files: readonly GitChangedFile[]): ChangeGroup[] {
  const of = (area: GitArea): ChangeRow[] =>
    files.flatMap((file) => {
      const side = file[area]
      return side === undefined ? [] : [{ key: `${area}:${file.path}`, file, area, ...side }]
    })
  const groups: ChangeGroup[] = [
    { id: 'merge', label: 'Merge Changes', rows: files.filter((f) => f.kind === 'conflicted').map(plain) },
    { id: 'index', label: 'Staged Changes', rows: of('index') },
    { id: 'work', label: 'Changes', rows: of('work') }
  ]
  return groups.filter((g) => g.rows.length > 0)
}

export interface PickedRow {
  path: string
  area?: GitArea | null
}

/** The row the preview shows: the picked one, the same file in its other group (it was just staged), else the first. */
export function shownRow(rows: readonly ChangeRow[], picked: PickedRow | null): ChangeRow | null {
  const same = picked === null ? [] : rows.filter((r) => r.file.path === picked.path)
  return same.find((r) => r.area === picked?.area) ?? same[0] ?? rows[0] ?? null
}

/** The part to diff: only a file with both parts needs one named; for any other the whole diff is the row's. */
export const diffArea = (r: ChangeRow): GitArea | undefined =>
  r.area !== null && r.file.index !== undefined && r.file.work !== undefined ? r.area : undefined

/** What the server would refuse to discard has no button: a submodule, a repository inside the repo, a file marked with `git add -N`. */
export const canDiscard = (r: ChangeRow): boolean =>
  r.area === 'work' && r.file.submodule !== true && r.kind !== 'added' && !r.file.path.endsWith('/')

export interface Ask {
  title: string
  message: string
  confirm: string
}

const files = (n: number): string => `${n} ${n === 1 ? 'file' : 'files'}`
const nameOf = (r: ChangeRow): string => r.file.path.slice(r.file.path.lastIndexOf('/') + 1)

/** The question before a discard: deleting an untracked file is said in so many words, since git keeps no copy of it. */
export function discardAsk(rows: readonly ChangeRow[]): Ask {
  const loose = rows.filter((r) => r.kind === 'untracked').length
  const tracked = rows.length - loose
  if (rows.length === 1) {
    const name = nameOf(rows[0])
    return loose === 1
      ? { title: `Delete ${name}?`, message: 'Git does not track this file yet, so it is deleted for good.', confirm: 'Delete file' }
      : {
          title: `Discard changes in ${name}?`,
          message:
            rows[0].file.index !== undefined
              ? 'The file goes back to its staged version. This cannot be undone.'
              : 'The file goes back to the last commit. This cannot be undone.',
          confirm: 'Discard changes'
        }
  }
  const parts = [
    ...(tracked > 0 ? [`Changes in ${files(tracked)} are discarded.`] : []),
    ...(loose > 0 ? [`${files(loose)} git does not track yet ${loose === 1 ? 'is' : 'are'} deleted for good.`] : [])
  ]
  return {
    title: `Discard all changes in ${files(rows.length)}?`,
    message: `${parts.join(' ')} This cannot be undone.`,
    confirm: 'Discard all'
  }
}

/** Asked when Commit is pressed with nothing staged. `n` counts the files past the list's cap too. */
export const commitAllAsk = (n: number): Ask => ({
  title: 'Nothing is staged',
  message: `Stage all changes (${files(n)}) and commit them?`,
  confirm: 'Stage all and commit'
})

/** Why Commit is off, or null. */
export function commitBlock(message: string, groups: readonly ChangeGroup[]): string | null {
  if (groups.some((g) => g.id === 'merge')) return 'Resolve the merge conflicts and stage those files first'
  return message.trim() === '' ? 'Write a message first' : null
}

// Kept per device until it is committed. Storage can be missing or throw, so every access is guarded.
const messageKey = (chatId: string): string => `zumibot:commit:${chatId}`

export function loadMessage(chatId: string): string {
  try {
    return localStorage.getItem(messageKey(chatId)) ?? ''
  } catch {
    return ''
  }
}

export function saveMessage(chatId: string, text: string): void {
  try {
    if (text === '') localStorage.removeItem(messageKey(chatId))
    else localStorage.setItem(messageKey(chatId), text)
  } catch {
    // storage unavailable: the message simply isn't kept across a reload
  }
}
