// A `#` reference in the composer: a chat or a board card whose snapshot rides along with a message as a .md file.
export type RefKind = 'chat' | 'card'
export interface RefTarget {
  kind: RefKind
  id: string
}

/** Longest `#` search text the picker sends. */
export const REF_QUERY_MAX = 60
/** Longest title kept in an attached file's name. */
export const REF_TITLE_MAX = 100

export const REF_TEXT = { chatGone: 'That chat no longer exists.', cardGone: 'That card no longer exists.' } as const

const KIND_LABEL: Record<RefKind, string> = { chat: 'Chat', card: 'Card' }

/** `Chat - <title>.md` / `Card - <title>.md`. Path separators and control characters would break the file name. */
export function refFileName(kind: RefKind, title: string): string {
  // Cut by code point: a unit cut could split an emoji and leave a lone surrogate in the name.
  const clean = [
    ...title
      .replace(/[/\\\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  ]
    .slice(0, REF_TITLE_MAX)
    .join('')
    .trim()
  return `${KIND_LABEL[kind]} - ${clean || 'Untitled'}.md`
}

export const sameRef = (a: RefTarget, b: RefTarget): boolean => a.kind === b.kind && a.id === b.id
