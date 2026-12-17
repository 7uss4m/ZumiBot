import { isAbsolute, relative, resolve } from 'node:path'

// A sandboxed Codex agent's run (governance.md 2.3): Codex's own OS sandbox under a permission profile ZumiBot writes for this one
// process. Checked against codex 0.178.0: reads are only what the profile lists, so the home folder and Codex's sign-in are not
// there, and off-list hosts are refused. What keeps a command inside is SANDBOX_POLICY: an approved escalation runs outside, and
// its request looks like any other command's, so no one is ever asked and codex refuses it itself.

type Access = 'read' | 'write' | 'deny'

export interface CodexSandbox {
  /** The profile's name, random per run: a project's or the user's config cannot add keys to a profile it cannot name. */
  id: string
  filesystem: Record<string, Access>
  hosts: string[]
  webSearch: boolean
}

export interface CodexSandboxInput {
  id: string
  write: string[]
  read: string[]
  /** Files and folders inside the writable ones that stay read-only (git hooks and config, the folder's agent settings). */
  protect: string[]
  /** Hidden whatever else is granted. Never empty: with one, a command an allow rule (`.rules`) matches stays in the sandbox too. */
  deny: string[]
  hosts: readonly string[]
  webSearch: boolean
}

/** No way out of the sandbox may be asked for: an escalation, a patch past the profile, more permissions or a rule's prompt all fail. */
export const SANDBOX_POLICY = {
  granular: { sandbox_approval: false, rules: false, mcp_elicitations: true, request_permissions: false, skill_approval: false }
} as const

/** The read-only twin of a profile, which a plan turn runs on. */
export const planProfile = (id: string): string => `${id}_plan`

const inside = (path: string, root: string): boolean => {
  const r = relative(root, path)
  return r === '' || (!r.startsWith('..') && !isAbsolute(r))
}
/** Whether `folder` is `path` or holds it. */
export const contains = (folder: string, path: string): boolean => inside(resolve(path), resolve(folder))
/** Whether either path holds the other. */
export const overlaps = (a: string, b: string): boolean => inside(resolve(a), resolve(b)) || inside(resolve(b), resolve(a))

export function codexSandbox(i: CodexSandboxInput): CodexSandbox {
  if (i.deny.length === 0) throw new Error('A Codex sandbox needs a denied path')
  // `:minimal` is codex's own list of system folders a program needs. Later entries win over earlier ones for the same path.
  const filesystem: Record<string, Access> = { ':minimal': 'read', '/etc': 'read' }
  for (const p of i.read) filesystem[resolve(p)] = 'read'
  for (const p of i.write) filesystem[resolve(p)] = 'write'
  for (const p of i.protect) filesystem[resolve(p)] = 'read'
  for (const p of i.deny) filesystem[resolve(p)] = 'deny'
  return {
    id: i.id,
    filesystem,
    hosts: [...i.hosts],
    webSearch: i.webSearch
  }
}

/** The process's config for the sandbox, as `-c` key and value. Both profiles: a turn picks one by name. */
export function sandboxConfig(s: CodexSandbox): Array<[string, unknown]> {
  // Without a listed host the network stays off, so no proxy runs at all.
  const network = { enabled: s.hosts.length > 0, domains: Object.fromEntries(s.hosts.map((h) => [h, 'allow'])) }
  const readOnly = Object.fromEntries(Object.entries(s.filesystem).map(([p, a]) => [p, a === 'write' ? 'read' : a]))
  return [
    [`permissions.${s.id}.filesystem`, s.filesystem],
    [`permissions.${s.id}.network`, network],
    [`permissions.${planProfile(s.id)}.filesystem`, readOnly],
    [`permissions.${planProfile(s.id)}.network`, network],
    ['default_permissions', s.id],
    ...(s.webSearch ? [] : [['web_search', 'disabled'] as [string, unknown]])
  ]
}
