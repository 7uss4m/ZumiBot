/** The composer's Rewrite (docs/architecture/ui.md): Haiku turns a rough draft into a clear task, shown before anything is sent. */

// A draft past this is not "rough": the rewrite would cost more than it saves, and the call's stdin stays small.
export const REWRITE_DRAFT_MAX_CHARS = 8000

/** Why the draft cannot be rewritten (the button's tooltip), or null when it can. */
export function rewriteIssue(draft: string): string | null {
  const text = draft.trim()
  if (text === '') return 'Type a draft first'
  if ([...text].length > REWRITE_DRAFT_MAX_CHARS) return 'Too long to rewrite'
  // A command's text is filled in by its prompt: rewriting it would change what runs.
  if (text.startsWith('/')) return 'Commands are sent as typed'
  return null
}

export const REWRITE_FAILED = 'Could not rewrite the draft. Try again, or send it as it is.'
