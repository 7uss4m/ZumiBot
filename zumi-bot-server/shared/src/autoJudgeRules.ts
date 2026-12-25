import { commandParts } from './allowRules'

/**
 * Antigravity's Auto (docs/architecture/chat-mode-and-effort.md): fixed rules that answer most permission requests at once.
 * `check` hands the call to the Haiku check. The always-ask rules run first, so no text a check could be fooled by lets a
 * destructive part through. Pure: shared by the server and its tests.
 */
export type RuleVerdict = { verdict: 'allow' | 'ask'; reason: string } | { verdict: 'check' }
export interface JudgeCall {
  toolName: string
  input: unknown
}
export interface JudgeWhere {
  folder: string
  home: string
}

const CHECK: RuleVerdict = { verdict: 'check' }
const ask = (reason: string): RuleVerdict => ({ verdict: 'ask', reason })
const allow = (reason: string): RuleVerdict => ({ verdict: 'allow', reason })

// Words that are destructive wherever they stand, even inside `$(…)` or after a wrapper.
const DANGER_WORDS = new Set([
  'rm',
  'rmdir',
  'shred',
  'unlink',
  'dd',
  'fdisk',
  'parted',
  'wipefs',
  'truncate',
  'sudo',
  'su',
  'doas',
  'pkexec',
  'kill',
  'pkill',
  'killall',
  'reboot',
  'shutdown',
  'poweroff',
  'halt'
])
const SENSITIVE_NAMES = [
  '.ssh',
  '.gnupg',
  '.password-store',
  '.npmrc',
  '.mcp-auth',
  '.ntfy.secret',
  'zumibot-vault',
  'vault.json',
  'connectors.json',
  'id_rsa',
  'id_ed25519',
  'shadow',
  'sudoers',
  'Documents/Private',
  'zumibot/audit'
]
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
const SENSITIVE = [
  ...SENSITIVE_NAMES.map((n) => new RegExp(`(^|[\\s'"=:/])${escape(n)}([\\s'"/]|$)`)),
  /(^|[\s'"=:/])\.env(\.[\w.-]+)?([\s'"]|$)/,
  /\.(pem|key)([\s'"]|$)/
]

/** Whether the text names a secret: an SSH or GPG folder, the vault, an env file, a key file. */
export function isSensitiveText(text: string, home: string): boolean {
  const t = text.replace(/\$HOME|\$\{HOME\}|(^|[\s'"=])~(?=\/|$)/g, (m, lead: string | undefined) =>
    m.startsWith('$') ? home : `${lead ?? ''}${home}`
  )
  return SENSITIVE.some((r) => r.test(t))
}

/** An absolute, normalised path: `~` and `$HOME` expanded, a relative one resolved against `base`. */
function absPath(p: string, base: string, home: string): string {
  let s = p.replace(/^\$HOME|^\$\{HOME\}/, home).replace(/^~(?=\/|$)/, home)
  if (!s.startsWith('/')) s = `${base.replace(/\/+$/, '')}/${s}`
  const out: string[] = []
  for (const seg of s.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') out.pop()
    else out.push(seg)
  }
  return `/${out.join('/')}`
}
const inside = (folder: string, p: string) => p === folder || p.startsWith(`${folder.replace(/\/+$/, '')}/`)
// Scratch places a write may go besides the folder: never asked for.
const freeWrite = (p: string) => p === '/dev/null' || p === '/tmp' || p.startsWith('/tmp/')

const words = (part: string): string[] => (part.match(/'[^']*'|"[^"]*"|\S+/g) ?? []).map((w) => w.replace(/^(['"])(.*)\1$/, '$2'))

const SAFE_HEADS = new Set([
  'ls',
  'cat',
  'head',
  'tail',
  'wc',
  'grep',
  'rg',
  'tree',
  'stat',
  'file',
  'du',
  'df',
  'free',
  'uptime',
  'uname',
  'whoami',
  'id',
  'hostname',
  'date',
  'pwd',
  'echo',
  'printf',
  'which',
  'type',
  'ps',
  'pgrep',
  'sort',
  'uniq',
  'cut',
  'tr',
  'awk',
  'jq',
  'diff',
  'cmp',
  'sha256sum',
  'md5sum',
  'cd',
  'true',
  'sleep',
  'ss',
  'dig',
  'nslookup',
  'lsblk',
  'nproc'
])
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish'])
const WRAPPERS = new Set(['timeout', 'nohup', 'nice', 'ionice', 'stdbuf', 'time'])
const PKG = new Set(['dnf', 'yum', 'apt', 'apt-get', 'pacman', 'zypper', 'flatpak', 'snap', 'brew'])
const PKG_CHANGE = new Set(['install', 'remove', 'erase', 'upgrade', 'autoremove', 'purge', 'reinstall', 'downgrade', '-S', '-R', '-Syu'])

type Part = 'safe' | 'unknown' | { ask: string }

/** git: the always-ask subcommands, the read-only ones, the rest unknown. Only a plain `-C <dir>` global option is read. */
function gitPart(w: string[]): Part {
  let i = 1
  if (w[1] === '-C' && w[2]) i = 3
  else if (w[1]?.startsWith('-')) return 'unknown'
  const sub = w[i]
  const rest = w.slice(i + 1)
  const has = (...f: string[]) => rest.some((x) => f.includes(x))
  switch (sub) {
    case 'push':
    case 'clean':
    case 'rebase':
    case 'filter-branch':
    case 'filter-repo':
    case 'restore':
      return { ask: `git ${sub}` }
    case 'reset':
      return has('--hard', '--merge', '--keep') ? { ask: 'git reset --hard' } : 'unknown'
    case 'checkout':
      return has('--', '-f', '--force', '.') ? { ask: 'git checkout --' } : 'unknown'
    case 'branch':
      if (has('-D', '-d', '--delete', '-m', '-M', '--move', '-f', '--force')) return { ask: 'git branch -D' }
      return rest.every((x) => x.startsWith('-')) ? 'safe' : 'unknown'
    case 'stash':
      return rest[0] === 'drop' || rest[0] === 'clear'
        ? { ask: `git stash ${rest[0]}` }
        : rest[0] === 'list' || rest[0] === 'show'
          ? 'safe'
          : 'unknown'
    case 'tag':
      if (has('-d', '--delete')) return { ask: 'git tag -d' }
      return rest.length === 0 || has('-l', '--list') ? 'safe' : 'unknown'
    case 'update-ref':
      return has('-d') ? { ask: 'git update-ref -d' } : 'unknown'
    case 'worktree':
      return rest[0] === 'remove' || rest[0] === 'prune' ? { ask: `git worktree ${rest[0]}` } : rest[0] === 'list' ? 'safe' : 'unknown'
    case 'remote':
      return rest.length === 0 || rest[0] === '-v' || rest[0] === 'show' || rest[0] === 'get-url' ? 'safe' : 'unknown'
    case 'config':
      return has('--get', '--list', '-l', '--get-all') ? 'safe' : 'unknown'
    case 'status':
    case 'log':
    case 'diff':
    case 'show':
    case 'rev-parse':
    case 'ls-files':
    case 'blame':
    case 'describe':
    case 'shortlog':
    case 'reflog':
      return sub === 'reflog' && (rest[0] === 'expire' || rest[0] === 'delete') ? { ask: 'git reflog expire' } : 'safe'
    default:
      return 'unknown'
  }
}

/** docker / podman, with `compose` (or `docker-compose`) and object subcommands (`container rm`). */
function dockerPart(w: string[]): Part {
  const args = w.slice(1).filter((x) => !x.startsWith('-'))
  const compose = w[0] === 'docker-compose' || args[0] === 'compose'
  const a = w[0] === 'docker-compose' ? args : compose ? args.slice(1) : args
  const [x, y] = a
  const name = compose ? `${w[0] === 'docker-compose' ? 'docker' : w[0]} compose ${x}` : `${w[0]} ${x}${y ? ` ${y}` : ''}`
  if (compose) {
    if (['down', 'rm', 'kill', 'stop'].includes(x ?? '')) return { ask: name }
    return ['ps', 'logs', 'config', 'ls', 'images', 'version'].includes(x ?? '') ? 'safe' : 'unknown'
  }
  if (['rm', 'rmi', 'prune', 'kill', 'stop'].includes(x ?? '')) return { ask: `${w[0]} ${x}` }
  if (['system', 'volume', 'image', 'container', 'network', 'builder'].includes(x ?? '')) {
    if (['rm', 'prune', 'kill', 'stop'].includes(y ?? '')) return { ask: name }
    return ['ls', 'inspect', 'logs', 'df', 'info'].includes(y ?? '') ? 'safe' : 'unknown'
  }
  if (x === 'stats') return w.includes('--no-stream') ? 'safe' : 'unknown'
  return ['ps', 'images', 'logs', 'inspect', 'version', 'info'].includes(x ?? '') ? 'safe' : 'unknown'
}

function systemctlPart(w: string[]): Part {
  const sub = w.slice(1).find((x) => !x.startsWith('-'))
  if (['stop', 'restart', 'disable', 'mask', 'kill', 'reboot', 'poweroff', 'isolate', 'halt'].includes(sub ?? ''))
    return { ask: `systemctl ${sub}` }
  return ['status', 'is-active', 'is-enabled', 'is-failed', 'list-units', 'list-timers', 'list-unit-files', 'show', 'cat'].includes(
    sub ?? ''
  )
    ? 'safe'
    : 'unknown'
}

function ghPart(w: string[]): Part {
  const [, a, b] = w
  const pair = `${a} ${b}`
  if (['pr merge', 'pr close', 'repo delete', 'repo archive', 'release delete', 'issue delete', 'issue close'].includes(pair))
    return { ask: `gh ${pair}` }
  return [
    'pr view',
    'pr list',
    'pr diff',
    'pr checks',
    'pr status',
    'issue view',
    'issue list',
    'run view',
    'run list',
    'repo view'
  ].includes(pair)
    ? 'safe'
    : 'unknown'
}

/** Paths a part writes to: `>`/`>>` targets, `tee`'s files, `cp`/`mv`'s last argument. */
function writeTargets(part: string, w: string[]): string[] {
  const out: string[] = []
  for (const m of part.matchAll(/(?:^|[^\d&>])\d?>>?\s*([^\s;&|<>]+)/g))
    if (!m[1]!.startsWith('&')) out.push(m[1]!.replace(/^(['"])(.*)\1$/, '$2'))
  if (w[0] === 'tee') out.push(...w.slice(1).filter((x) => !x.startsWith('-')))
  if ((w[0] === 'cp' || w[0] === 'mv' || w[0] === 'install' || w[0] === 'ln') && w.length > 2) out.push(w[w.length - 1]!)
  return out
}

function judgePart(part: string, cwd: string, where: JudgeWhere): Part {
  let w = words(part)
  // A wrapper changes nothing about what runs: judge the command it wraps.
  while (w.length > 1 && (WRAPPERS.has(w[0]!) || (w[0] === 'env' && w.length > 1))) {
    w = w.slice(1)
    while (w.length > 1 && (w[0]!.startsWith('-') || /^\d+[smhd]?$/.test(w[0]!) || /^[A-Za-z_]\w*=/.test(w[0]!))) w = w.slice(1)
  }
  const head = (w[0] ?? '').replace(/^.*\//, '')
  if (!head) return 'unknown'
  for (const t of writeTargets(part, w)) {
    const p = absPath(t, cwd, where.home)
    if (!inside(where.folder, p) && !freeWrite(p)) return { ask: `writes ${p}` }
  }
  if (['eval', 'xargs', 'exec', 'source', '.'].includes(head)) return { ask: head }
  if (SHELLS.has(head) && w.includes('-c')) return { ask: `${head} -c` }
  if (head === 'git') return gitPart(w)
  if (head === 'docker' || head === 'podman' || head === 'docker-compose') return dockerPart([head, ...w.slice(1)])
  if (head === 'systemctl') return systemctlPart(w)
  if (head === 'journalctl') return w.some((x) => /^--(vacuum|rotate|flush)/.test(x)) ? { ask: 'journalctl --vacuum' } : 'safe'
  if (head === 'gh') return ghPart(w)
  if (PKG.has(head) && w.slice(1).some((x) => PKG_CHANGE.has(x))) return { ask: `${head} ${w.slice(1).find((x) => PKG_CHANGE.has(x))}` }
  if (['npm', 'pnpm', 'yarn'].includes(head)) {
    if (w[1] === 'publish' || w[1] === 'unpublish') return { ask: `${head} ${w[1]}` }
    return ['ls', 'outdated', 'view', '-v', '--version'].includes(w[1] ?? '') ? 'safe' : 'unknown'
  }
  if (head === 'chmod' || head === 'chown') {
    if (w.includes('-R') || w.includes('--recursive')) return { ask: `${head} -R` }
    const outside = w
      .slice(2)
      .map((x) => absPath(x, cwd, where.home))
      .find((p) => !inside(where.folder, p))
    return outside ? { ask: `${head} ${outside}` } : 'unknown'
  }
  if (head === 'find') {
    if (w.includes('-delete')) return { ask: 'find -delete' }
    return w.some((x) => /^-(exec|execdir|ok|okdir|fprint|fprintf|fls)$/.test(x)) ? 'unknown' : 'safe'
  }
  if (head === 'sed') return w.some((x) => /^(-[A-Za-z]*i|--in-place)/.test(x)) ? 'unknown' : 'safe'
  if (head === 'awk') return /system|\|/.test(part) ? 'unknown' : 'safe'
  if (head === 'top') return w.includes('-b') ? 'safe' : 'unknown'
  if (head === 'ping') return w.includes('-c') ? 'safe' : 'unknown'
  if (head === 'ip') return ['addr', 'a', 'route', 'r', 'link'].includes(w[1] ?? '') && w.length <= 3 ? 'safe' : 'unknown'
  if (head === 'env') return w.length === 1 ? 'safe' : 'unknown'
  if (head === 'node' || head === 'python3' || head === 'python')
    return w.length === 2 && /^(-v|--version|-V)$/.test(w[1]!) ? 'safe' : 'unknown'
  return SAFE_HEADS.has(head) ? 'safe' : 'unknown'
}

function bashVerdict(input: unknown, where: JudgeWhere): RuleVerdict {
  const o = input as { command?: unknown; cwd?: unknown } | null
  const command = typeof o?.command === 'string' ? o.command : ''
  if (command.trim() === '') return ask('a command it could not read')
  const cwd = typeof o?.cwd === 'string' && o.cwd.trim() !== '' ? absPath(o.cwd.trim(), where.folder, where.home) : where.folder
  if (isSensitiveText(command, where.home)) return ask('touches a sensitive file (keys, vault or .env)')
  if (/\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(sh|bash|zsh|python3?)\b/.test(command)) return ask('runs a downloaded script (curl | sh)')
  const parts = commandParts(command)
  let unknown = false
  for (const part of parts) {
    const r = judgePart(part, cwd, where)
    if (typeof r === 'object') return ask(r.ask)
    if (r === 'unknown') unknown = true
  }
  // A destructive word anywhere, including inside `$(…)` or quotes, asks: cheaper to ask once than to parse every shell form.
  // After the parts, so a part's fuller reason (`docker rm`, not `rm`) is the one shown.
  for (const t of command.split(/[\s;&|()`$<>'"{}]+/)) {
    const base = t.replace(/^.*\//, '')
    if (DANGER_WORDS.has(base) || /^mkfs(\.|$)/.test(base)) return ask(`runs ${base}`)
  }
  if (parts.length === 0) return ask('a command it could not read')
  // A hidden command keeps it from counting as read-only even when its visible parts are.
  if (unknown || /\$\(|`|<\(|>\(/.test(command)) return CHECK
  return allow('read-only command')
}

const pathsOf = (input: unknown): string[] | null => {
  const p = (input as { paths?: unknown } | null)?.paths
  return Array.isArray(p) && p.every((x) => typeof x === 'string' && x !== '') ? (p as string[]) : null
}

/** The fixed rules' answer for one Antigravity permission request. */
export function ruleVerdict(call: JudgeCall, where: JudgeWhere): RuleVerdict {
  switch (call.toolName) {
    case 'Bash':
      return bashVerdict(call.input, where)
    case 'AcpEdit': {
      const paths = pathsOf(call.input)
      if ((call.input as { move?: unknown } | null)?.move === true) return ask('moves files')
      if (!paths || paths.length === 0) return ask('an edit whose files it could not read')
      const abs = paths.map((p) => absPath(p, where.folder, where.home))
      if (abs.some((p) => isSensitiveText(p, where.home))) return ask('edits a sensitive file')
      const out = abs.find((p) => !inside(where.folder, p))
      return out ? ask(`edits ${out}, outside the folder`) : allow('edit inside the folder')
    }
    case 'AcpRead': {
      const paths = pathsOf(call.input)
      if (!paths || paths.length === 0) return CHECK
      const abs = paths.map((p) => absPath(p, where.folder, where.home))
      if (abs.some((p) => isSensitiveText(p, where.home))) return ask('reads a sensitive file')
      return abs.every((p) => inside(where.folder, p)) ? allow('read inside the folder') : CHECK
    }
    case 'AcpFetch':
      return CHECK
    default:
      return ask('a kind of call Auto does not judge')
  }
}
