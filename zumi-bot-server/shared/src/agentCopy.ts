const COPY_SUFFIX = /-copy(?:-(\d+))?$/

/**
 * The name of an agent's copy: "reviewer" -> "reviewer-copy", then "reviewer-copy-2", the first no name in `taken` has.
 * A copy of a copy bumps its number instead of stacking "-copy-copy". A plain trailing number ("claude-5") is part of
 * the name, never bumped. The result keeps NAME_PATTERN: lowercase letters, digits and single hyphens.
 */
export function agentCopyName(name: string, taken: readonly string[]): string {
  let base = name
  let n = 1
  const m = COPY_SUFFIX.exec(name)
  if (m && m.index > 0) {
    base = name.slice(0, m.index)
    n = m[1] === undefined ? 2 : Number(m[1]) + 1
  }
  const used = new Set(taken)
  for (; ; n++) {
    const candidate = n === 1 ? `${base}-copy` : `${base}-copy-${n}`
    if (!used.has(candidate)) return candidate
  }
}
