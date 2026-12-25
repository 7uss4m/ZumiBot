export const PASSWORD_MIN = 16

/**
 * The one rule for a new password, shared by `set-password` and the browser wizard: the NFKC length, counted the
 * same way `derive` normalises it, so "16 characters" means the same on both sides. Null means it is usable.
 */
export function passwordProblem(raw: string): string | null {
  return raw.normalize('NFKC').length < PASSWORD_MIN ? `Use at least ${PASSWORD_MIN} characters.` : null
}
