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
  'zumibot/audit',
  '.aws',
  '.kube',
  '.docker/config.json',
  '.netrc',
  '.git-credentials',
  '.config/gh',
  '.pgpass',
  'credentials',
  '.vault-token'
]
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
// What may stand before and after a name in a command: spaces, quotes, a path separator, shell punctuation.
const BEFORE = `(^|[\\s'"=:/;&|()<>])`
const AFTER = `([\\s'"/;&|()<>]|$)`
const SENSITIVE = [
  ...SENSITIVE_NAMES.map((n) => new RegExp(`${BEFORE}${escape(n)}${AFTER}`)),
  new RegExp(`/secrets${AFTER}|${BEFORE}secrets/`),
  new RegExp(`${BEFORE}\\.env(\\.[\\w.-]+)?([\\s'";&|()<>]|$)`),
  /\.(pem|key)([\s'";&|()<>]|$)/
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

/** One shell word, unquoted. `glob` and `expands` tell what the shell would still rewrite. */
interface Word {
  text: string
  glob: boolean
  expands: boolean
}

/** End of the `(…)` whose `(` is at `i`. */
function groupEnd(s: string, i: number): number {
  for (let depth = 0; i < s.length; i++) {
    if (s[i] === '(') depth++
    else if (s[i] === ')' && --depth === 0) return i + 1
  }
  return s.length
}

/**
 * The words of a command and the files its redirections write, quote-aware. Heredoc bodies and comments are skipped. What
 * sits inside `$(…)` or backticks stays part of its word: such a command is never allowed anyway.
 */
function scan(s: string): { words: Word[]; writes: Word[] } {
  const words: Word[] = []
  const writes: Word[] = []
  const heredocs: string[] = []
  let cur: Word | null = null
  let next: 'word' | 'write' | 'read' | 'heredoc' = 'word'
  const word = (): Word => (cur ??= { text: '', glob: false, expands: false })
  const flush = (): void => {
    if (!cur) return
    if (next === 'write') writes.push(cur)
    else if (next === 'heredoc') heredocs.push(cur.text)
    else if (next === 'word') words.push(cur)
    cur = null
    next = 'word'
  }
  let i = 0
  const take = (end: number): void => {
    word().text += s.slice(i, end)
    word().expands = true
    i = end
  }
  while (i < s.length) {
    const c = s[i]!
    const n = s[i + 1]
    if (c === '\\') {
      if (n !== '\n') word().text += n ?? ''
      i += 2
    } else if (c === "'") {
      const j = s.indexOf("'", i + 1)
      word().text += s.slice(i + 1, j < 0 ? s.length : j)
      i = j < 0 ? s.length : j + 1
    } else if (c === '"') {
      const w = word()
      for (i++; i < s.length && s[i] !== '"'; i++) {
        if (s[i] === '\\' && '"\\$`'.includes(s[i + 1] ?? '')) i++
        else if (s[i] === '$' || s[i] === '`') w.expands = true
        w.text += s[i] ?? ''
      }
      i++
    } else if (c === '`') {
      const j = s.indexOf('`', i + 1)
      take(j < 0 ? s.length : j + 1)
    } else if ((c === '$' || c === '<' || c === '>') && n === '(') {
      take(groupEnd(s, i + 1))
    } else if (c === '$') {
      take(i + 1)
    } else if (c === '>' || c === '<' || (c === '&' && n === '>')) {
      // A number right before the operator is its file descriptor, not a word.
      if (cur && /^\d+$/.test((cur as Word).text)) cur = null
      flush()
      const op = /^(<<<|<<-?|<>|<&|<|&>>|&>|>>|>\||>&|>)/.exec(s.slice(i))![0]
      i += op.length
      if (op === '>&' || op === '<&') {
        const fd = /^(\d+|-)(?![^\s;&|()<>])/.exec(s.slice(i))
        if (fd) {
          i += fd[0].length
          continue
        }
      }
      next = op === '<<' || op === '<<-' ? 'heredoc' : op === '<<<' || op === '<' || op === '<&' ? 'read' : 'write'
    } else if (c === '\n') {
      flush()
      next = 'word'
      i++
      for (const end of heredocs.splice(0)) {
        while (i < s.length) {
          const nl = s.indexOf('\n', i)
          const line = s.slice(i, nl < 0 ? s.length : nl).trim()
          i = nl < 0 ? s.length : nl + 1
          if (line === end) break
        }
      }
    } else if (/[\s;&|()]/.test(c)) {
      flush()
      i++
    } else if (c === '#' && !cur) {
      const nl = s.indexOf('\n', i)
      i = nl < 0 ? s.length : nl
    } else {
      if ('*?[{'.includes(c) && !(c === '{' && (n === undefined || /\s/.test(n)))) word().glob = true
      word().text += c
      i++
    }
  }
  flush()
  return { words, writes }
}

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

const isDangerWord = (w: string) => DANGER_WORDS.has(w) || /^mkfs(\.|$)/.test(w)

type Part = 'safe' | 'unknown' | { ask: string }

/** The arguments that are not options; `valued` names the options whose value is the next argument. */
function operands(args: string[], valued: string[] = []): string[] {
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (a === '--') return [...out, ...args.slice(i + 1)]
    if (valued.includes(a)) i++
    else if (a === '-' || !a.startsWith('-')) out.push(a)
  }
  return out
}

/** The values given to an output option: `-o f`, `-of`, `--output f`, `--output=f` and GNU's shortened long forms. */
function optionValues(args: string[], short: string | null, long: string): string[] {
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (a === '--') break
    if (a.startsWith('--')) {
      const [name, ...rest] = a.slice(2).split('=')
      if (name && long.startsWith(name)) out.push(rest.length > 0 ? rest.join('=') : (args[++i] ?? ''))
    } else if (short && a.startsWith('-')) {
      const at = a.indexOf(short, 1)
      if (at > 0) out.push(a.slice(at + 1) || (args[++i] ?? ''))
    }
  }
  return out
}

/** git's options before the subcommand. `dir` is where `-C` moves it; `plain` is false when an option could change what runs. */
function gitGlobals(args: string[]): { rest: string[]; dirs: string[]; plain: boolean; danger: boolean } {
  const dirs: string[] = []
  let plain = true
  let danger = false
  let i = 0
  for (; i < args.length && args[i]!.startsWith('-'); i++) {
    const a = args[i]!
    if (a === '-C') dirs.push(args[++i] ?? '')
    else if (a === '-c') {
      const v = args[++i] ?? ''
      plain = false
      danger ||= /^alias\./i.test(v) || v.includes('!') || v.split(/[\s=;&|()]+/).some(isDangerWord)
    } else if (!['--no-pager', '-P', '--no-optional-locks'].includes(a)) {
      plain = false
      if (['--git-dir', '--work-tree', '--namespace', '--config-env', '--exec-path'].includes(a)) i++
    }
  }
  return { rest: args.slice(i), dirs, plain, danger }
}

/** git: the always-ask subcommands, the read-only ones, the rest unknown. */
function gitPart(args: string[]): Part {
  const g = gitGlobals(args)
  if (g.danger) return { ask: 'git -c that can run a command' }
  const r = gitSub(g.rest[0], g.rest.slice(1))
  // `--ext-diff` and `--textconv` run programs named in the config.
  const runs = g.rest.some((x) => x === '--ext-diff' || x === '--textconv')
  return r === 'safe' && (!g.plain || runs) ? 'unknown' : r
}

function gitSub(sub: string | undefined, rest: string[]): Part {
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

// docker and compose options that take the next word, so it is not mistaken for the subcommand.
const DOCKER_VALUED = [
  '-f',
  '--file',
  '-p',
  '--project-name',
  '--project-directory',
  '--env-file',
  '--profile',
  '-H',
  '--host',
  '--context',
  '-c',
  '--config',
  '-l',
  '--log-level',
  '--ansi',
  '--progress',
  '--parallel'
]

/** docker / podman, with `compose` (or `docker-compose`) and object subcommands (`container rm`). */
function dockerPart(head: string, args: string[]): Part {
  let i = 0
  const nextOperand = (): string | undefined => {
    while (i < args.length && args[i]!.startsWith('-')) i += DOCKER_VALUED.includes(args[i]!) ? 2 : 1
    return args[i++]
  }
  let x = nextOperand()
  const compose = head === 'docker-compose' || x === 'compose'
  if (compose && x === 'compose') x = nextOperand()
  const after = args.slice(i)
  const y = nextOperand()
  const engine = head === 'docker-compose' ? 'docker' : head
  if (compose) {
    const name = `${engine} compose ${x}`
    if (['down', 'rm', 'kill', 'stop'].includes(x ?? '')) return { ask: name }
    return ['ps', 'logs', 'config', 'ls', 'images', 'version'].includes(x ?? '') &&
      !(x === 'config' && optionValues(after, 'o', 'output').length > 0)
      ? 'safe'
      : 'unknown'
  }
  if (['rm', 'rmi', 'prune', 'kill', 'stop'].includes(x ?? '')) return { ask: `${engine} ${x}` }
  if (['system', 'volume', 'image', 'container', 'network', 'builder'].includes(x ?? '')) {
    if (['rm', 'prune', 'kill', 'stop'].includes(y ?? '')) return { ask: `${engine} ${x} ${y}` }
    return ['ls', 'inspect', 'logs', 'df', 'info'].includes(y ?? '') ? 'safe' : 'unknown'
  }
  if (x === 'stats') return args.includes('--no-stream') ? 'safe' : 'unknown'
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

/** Files a command's arguments write. */
function argWrites(head: string, args: string[]): string[] {
  if (head === 'tee') return operands(args)
  if (head === 'sort') return optionValues(args, 'o', 'output')
  if (head === 'tree') return optionValues(args, 'o', 'output')
  if (head === 'uniq') return operands(args, ['-f', '-s', '-w']).slice(1, 2)
  if (head === 'git') {
    const g = gitGlobals(args)
    if (!['diff', 'log', 'show'].includes(g.rest[0] ?? '')) return []
    // A relative output is relative to where `-C` moved git.
    const dir = g.dirs.reduce((a, b) => (b.startsWith('/') || b.startsWith('~') || !a ? b : `${a}/${b}`), '')
    return optionValues(g.rest, null, 'output').map((p) => (dir && !p.startsWith('/') ? `${dir}/${p}` : p))
  }
  if (head === 'docker' || head === 'podman' || head === 'docker-compose')
    return args.includes('config') ? optionValues(args.slice(args.indexOf('config')), 'o', 'output') : []
  if (head === 'cp' || head === 'mv' || head === 'install' || head === 'ln') {
    const to = optionValues(args, 't', 'target-directory')
    if (to.length > 0) return to
    const files = operands(args)
    return files.length > 1 ? files.slice(-1) : []
  }
  return []
}

/** Where a command may be running: every folder a `cd` in it could reach. `lost` once one cannot be followed. */
interface Cwds {
  dirs: string[]
  lost: boolean
}

/** Whether only the shell knows which path this word becomes. */
const unreadable = (w: Word) => w.glob || w.expands || /[$`*?[{]/.test(w.text) || /^~[^/]/.test(w.text)

/** Why writing (or moving away) `t` must be asked, or null when it stays inside the folder or tmp. */
function outside(t: string, cwds: Cwds, where: JudgeWhere): string | null {
  const relative = !t.startsWith('/') && !/^~(\/|$)/.test(t)
  if (relative && cwds.lost) return `${t} after a cd it cannot follow`
  for (const dir of relative ? cwds.dirs : ['/']) {
    const p = absPath(t, dir, where.home)
    if (!inside(where.folder, p) && !freeWrite(p)) return p
  }
  return null
}

function writeAsk(w: Word, cwds: Cwds, where: JudgeWhere): string | null {
  if (unreadable(w)) return `writes to a path it cannot read (${w.text})`
  const out = outside(w.text, cwds, where)
  return out === null ? null : `writes ${out}`
}

/** An unquoted glob for hidden files under the home folder (`~/.s*`, `$HOME/.*`) can reach a secret without naming it. */
function hiddenGlob(w: Word, cwds: Cwds, where: JudgeWhere): boolean {
  if (!w.glob) return false
  const path = w.text.replace(/^\$HOME|^\$\{HOME\}/, where.home).replace(/^~(?=\/|$)/, where.home)
  const segs = path.split('/')
  const at = segs.findIndex((x) => (x.startsWith('.') && x !== '.' && x !== '..' && /[*?[{]/.test(x)) || /^\{.*\./.test(x))
  if (at < 0) return false
  const before = segs.slice(0, at).join('/') || (path.startsWith('/') ? '/' : '.')
  if (!before.startsWith('/') && cwds.lost) return true
  return cwds.dirs.some((dir) => inside(where.home, absPath(before, dir, where.home)))
}

/** The command a part really runs: `command`, `builtin` and wrappers dropped, then its name without a path. */
function unwrap(words: Word[]): { head: string; args: Word[] } {
  let w = words
  // A wrapper changes nothing about what runs: judge the command it wraps.
  while (w.length > 1 && (WRAPPERS.has(w[0]!.text) || ['env', 'command', 'builtin'].includes(w[0]!.text))) {
    w = w.slice(1)
    while (w.length > 1 && (w[0]!.text.startsWith('-') || /^\d+[smhd]?$/.test(w[0]!.text) || /^[A-Za-z_]\w*=/.test(w[0]!.text)))
      w = w.slice(1)
  }
  return { head: (w[0]?.text ?? '').replace(/^.*\//, ''), args: w.slice(1) }
}

/** Collects the folders the parts `cd` into. All parts are judged against all of them: parts lose their order and repeats. */
function cwdsOf(parts: string[], start: string, where: JudgeWhere): Cwds {
  const cwds: Cwds = { dirs: [start], lost: false }
  for (const part of parts) {
    const { head, args } = unwrap(scan(part).words)
    if (head === 'popd') cwds.lost = true
    if (head !== 'cd' && head !== 'pushd') continue
    let i = 0
    while (i < args.length && /^-[LPe@-]+$/.test(args[i]!.text)) i++
    const to = args[i]
    const relative = to && !to.text.startsWith('/') && !/^~(\/|$)/.test(to.text)
    // A relative `..` may be repeated, which the parts do not show.
    if (to && (unreadable(to) || to.text === '-' || (relative && to.text.split('/').includes('..')))) cwds.lost = true
    else {
      const from = relative ? cwds.dirs : ['/']
      cwds.dirs = [...new Set([...cwds.dirs, ...from.map((d) => absPath(to?.text ?? where.home, d, where.home))])]
    }
    if (cwds.dirs.length > 16) return { dirs: cwds.dirs.slice(0, 16), lost: true }
  }
  return cwds
}

/** Read-only heads that stop being so with some arguments. */
function canChange(head: string, args: string[]): boolean {
  if (head === 'ss') return args.some((x) => /^(-[A-Za-z]*K|--kill)/.test(x))
  if (head === 'file') return args.some((x) => /^(-[A-Za-z]*C|--compile)/.test(x))
  if (head === 'awk') return args.some((x) => />|\||system|^-[fi]|^--(file|include)/.test(x))
  if (head === 'rg') return args.some((x) => /^--pre(-glob)?(=|$)/.test(x))
  if (head === 'sort') return args.some((x) => /^--co/.test(x))
  if (head === 'hostname') return operands(args).length > 0 || args.some((x) => /^(-[A-Za-z]*[bF]|--[bf]i?)/.test(x))
  if (head === 'date')
    return (
      args.some((x) => /^(-[A-Za-z]*s|--s)/.test(x)) ||
      operands(args, ['-d', '-r', '-f', '--date', '--reference', '--file']).some((x) => !x.startsWith('+'))
    )
  return false
}

function judgePart(part: string, cwds: Cwds, where: JudgeWhere): Part {
  const { words } = scan(part)
  const { head, args } = unwrap(words)
  if (!head) return 'unknown'
  const w = [head, ...args.map((a) => a.text)]
  const rest = w.slice(1)
  for (const t of argWrites(head, rest)) {
    const word = args.find((a) => a.text === t) ?? { text: t, glob: false, expands: false }
    const why = writeAsk(word, cwds, where)
    if (why) return { ask: why }
  }
  if (head === 'mv') {
    const to = optionValues(rest, 't', 'target-directory')
    const from = to.length > 0 ? operands(rest, ['-t', '--target-directory']) : operands(rest).slice(0, -1)
    for (const src of from) {
      const out = /[$`]|^~[^/]/.test(src) ? src : outside(src, cwds, where)
      if (out !== null) return { ask: `moves ${out}` }
    }
  }
  if (isDangerWord(head)) return { ask: `runs ${head}` }
  if (words.some((x) => hiddenGlob(x, cwds, where))) return { ask: 'may read a secret through a glob' }
  if (['eval', 'xargs', 'exec', 'source', '.'].includes(head)) return { ask: head }
  if (SHELLS.has(head) && w.includes('-c')) return { ask: `${head} -c` }
  if (head === 'git') return gitPart(rest)
  if (head === 'docker' || head === 'podman' || head === 'docker-compose') return dockerPart(head, rest)
  if (head === 'systemctl') return systemctlPart(w)
  if (head === 'journalctl') return w.some((x) => /^--(vacuum|rotate|flush)/.test(x)) ? { ask: 'journalctl --vacuum' } : 'safe'
  if (head === 'gh') return ghPart(w)
  if (PKG.has(head) && rest.some((x) => PKG_CHANGE.has(x))) return { ask: `${head} ${rest.find((x) => PKG_CHANGE.has(x))}` }
  if (['npm', 'pnpm', 'yarn'].includes(head)) {
    if (w[1] === 'publish' || w[1] === 'unpublish') return { ask: `${head} ${w[1]}` }
    return ['ls', 'outdated', 'view', '-v', '--version'].includes(w[1] ?? '') ? 'safe' : 'unknown'
  }
  if (head === 'chmod' || head === 'chown') {
    if (w.includes('-R') || w.includes('--recursive')) return { ask: `${head} -R` }
    const out = w
      .slice(2)
      .map((x) => outside(x, cwds, where))
      .find((p) => p !== null)
    return out ? { ask: `${head} ${out}` } : 'unknown'
  }
  if (head === 'find') {
    if (w.includes('-delete')) return { ask: 'find -delete' }
    return w.some((x) => /^-(exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/.test(x)) ? 'unknown' : 'safe'
  }
  if (head === 'sed') return w.some((x) => /^(-[A-Za-z]*i|--in-place)/.test(x)) ? 'unknown' : 'safe'
  if (head === 'top') return w.includes('-b') ? 'safe' : 'unknown'
  if (head === 'ping') return w.includes('-c') ? 'safe' : 'unknown'
  if (head === 'ip') return ['addr', 'a', 'route', 'r', 'link'].includes(w[1] ?? '') && w.length <= 3 ? 'safe' : 'unknown'
  if (head === 'env') return w.length === 1 ? 'safe' : 'unknown'
  if (head === 'node' || head === 'python3' || head === 'python')
    return w.length === 2 && /^(-v|--version|-V)$/.test(w[1]!) ? 'safe' : 'unknown'
  if (canChange(head, rest)) return 'unknown'
  return SAFE_HEADS.has(head) ? 'safe' : 'unknown'
}

function bashVerdict(input: unknown, where: JudgeWhere): RuleVerdict {
  const o = input as { command?: unknown; cwd?: unknown } | null
  const command = typeof o?.command === 'string' ? o.command : ''
  if (command.trim() === '') return ask('a command it could not read')
  const cwd = typeof o?.cwd === 'string' && o.cwd.trim() !== '' ? absPath(o.cwd.trim(), where.folder, where.home) : where.folder
  // Without joined lines, empty quotes and backslashes, so `r''m` and `\rm` read as they run.
  const bare = command
    .replace(/\\\n/g, '')
    .replace(/''|""/g, '')
    .replace(/\\(?=[A-Za-z.])/g, '')
  if (isSensitiveText(command, where.home) || isSensitiveText(bare, where.home))
    return ask('touches a sensitive file (keys, vault or .env)')
  if (/\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?((\S*\/)?env\s+)?(\S*\/)?(sh|bash|zsh|dash|python3?)\b/.test(bare))
    return ask('runs a downloaded script (curl | sh)')
  const parts = commandParts(command)
  const cwds = cwdsOf(parts, cwd, where)
  let unknown = false
  for (const part of parts) {
    const r = judgePart(part, cwds, where)
    if (typeof r === 'object') return ask(r.ask)
    if (r === 'unknown') unknown = true
  }
  // Redirections are read from the whole command: the parts drop a leading one and one that stands alone.
  for (const target of scan(command).writes) {
    const why = writeAsk(target, cwds, where)
    if (why) return ask(why)
  }
  // A destructive word anywhere, including inside `$(…)` or quotes, asks: cheaper to ask once than to parse every shell form.
  // After the parts, so a part's fuller reason (`docker rm`, not `rm`) is the one shown.
  const danger = bare
    .split(/[\s;&|()`$<>'"{}]+/)
    .map((t) => t.replace(/^.*\//, ''))
    .find(isDangerWord)
  if (danger) return ask(`runs ${danger}`)
  if (parts.length === 0) return ask('a command it could not read')
  // A hidden command, or a variable set for one (`GIT_EXTERNAL_DIFF=…`), keeps it from counting as read-only.
  if (unknown || /\$\(|`|<\(|>\(/.test(command) || /(^|[;&|({\n]|\b(then|do|else)\s|\benv(\s+-\S+)*\s)\s*[A-Za-z_]\w*\+?=/.test(command))
    return CHECK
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
