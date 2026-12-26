// What a backup holds (docs/architecture/backup.md). One list serves both sides: a top-level name kept here never goes
// into a backup, and a restore leaves this server's own copy in place. Everything else in the data folder — including
// `workflows.json`, `miniapps.json`, `miniapps-state/`, `miniapps-data/`, and `whiteboards/` — is backed up and restored.

// Each machine's own, by top-level name in the data folder:
// - the sign-in (auth.json) and push keys/subscriptions (a subscription only works with the keys it was made under);
// - the lock and control socket of the running server;
// - the audit log (each machine's own record of its runs; it also holds isolation.json, which only isolation:set writes);
// - runtime state whose pids, paths or profiles mean nothing elsewhere (as sync.mjs's LOCAL_ONLY_EXCLUDES);
// - secrets and trust confirmed on this machine: webhook secrets, ACP launches, channel tokens, the OpenRouter keys (voice and
//   Jev, both plain text), the local model server's address and token, mail places;
// - the terminals on/off switch (terminals.json): a restore must not turn shells off or on for another machine;
// - per-machine state (spend caps, Night Shift, Remembered threads, Autopilot runs, the quiet-hours "last summary" mark, the Welcome back card, channel offsets, update files) and caches;
// - the restore's own folders and result.
const KEPT_HERE = new Set([
  'auth.json',
  'welcome-back.json',
  'server.lock',
  'control.sock',
  'notify-devices.json',
  'notify-vapid.json',
  'audit',
  'browsers',
  'browser-runtime',
  'browser-shots',
  'proofs',
  'workflow-files',
  'desktops',
  'host-desktops',
  'claude-tmp',
  'grok-guard',
  'pause-flags',
  'processes',
  'peer-chats',
  'pack-stash',
  'routine-hooks.json',
  'workflow-hooks.json',
  'protocol-launch.json',
  'terminals.json',
  'channel-state.json',
  'channel-tokens.json',
  'peers.json',
  'web-pick.json',
  'voice.json',
  'jev.json',
  'local.json',
  'workflow-mail.json',
  'spend-caps.json',
  'night-shift.json',
  'remembering.json',
  'autopilot.json',
  'quiet-summary.json',
  'usage-estimates.json',
  'update.json',
  'update-log.txt',
  'update-rolled-back',
  'updates',
  'restore',
  'teleport',
  'restore-result.json'
])

/** True for a top-level entry of the data folder that belongs to this machine: not backed up, and kept by a restore. */
export function keptHere(top: string): boolean {
  // Any case: on a case-insensitive disk (a Mac) a backup's `Auth.json` would land on this server's auth.json.
  const t = top.toLowerCase()
  // A vault key never belongs in the data folder (the server refuses one there); if one were, it stays out all the same.
  return KEPT_HERE.has(t) || t.startsWith('vault.key') || t.startsWith('before-restore-') || t.endsWith('.pre-rename')
}

/** The ~/.claude parts a backup carries: the Claude setup and the session logs a chat resumes from. Never credentials or settings. */
export const CLAUDE_PARTS = ['agents', 'skills', 'agent-memory', 'projects', 'file-history', 'CLAUDE.md'] as const

/**
 * True for a ~/.claude path (relative, `/`-separated) a backup carries. Claude's own synced skills and the trash, and the
 * e2e/scratch sessions under /tmp, are throwaway (as sync.mjs's CLAUDE_DIRS).
 */
export function claudeIncluded(rel: string): boolean {
  const parts = rel.split('/')
  const top = parts[0]!
  if (!(CLAUDE_PARTS as readonly string[]).includes(top)) return false
  if (top === 'CLAUDE.md') return parts.length === 1
  if (parts.length < 2) return false
  if (top === 'skills' && (parts[1] === 'synced' || parts[1] === '.trash')) return false
  if (top === 'projects' && parts[1]!.startsWith('-tmp-')) return false
  return true
}

/** A zip entry path: relative, `/`-separated, no empty, `.` or `..` part, no backslash, drive letter or control character. */
export function safeRelPath(p: string): boolean {
  if (!p || p.length > 4096) return false
  if (/[\\\u0000-\u001f\u007f]/.test(p) || /^[a-zA-Z]:/.test(p)) return false
  return p.split('/').every((x) => x !== '' && x !== '.' && x !== '..')
}
