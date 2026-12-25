import { commandParts } from './allowRules'
import {
  absPath,
  cwdsOf,
  freeWrite,
  inside,
  operands,
  optionValues,
  rawSubstitutions,
  scan,
  substitutions,
  unreadable,
  unwrap,
  type Cwds,
  type JudgeWhere,
  type Word
} from './autoJudgeScan'

export type { JudgeWhere }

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
  'run0',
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
  '.vault-token',
  'logins.json',
  'key4.db',
  'cookies.sqlite',
  '.config/zumibot',
  '.local/share/zumibot'
]
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
// What may stand before and after a name in a command: spaces, quotes, a path separator, shell punctuation.
const BEFORE = `(^|[\\s'"=:/;&|()<>])`
const AFTER = `([\\s'"/;&|()<>]|$)`
const SENSITIVE = [
  ...SENSITIVE_NAMES.map((n) => new RegExp(`${BEFORE}${escape(n)}${AFTER}`)),
  new RegExp(`/secrets${AFTER}|${BEFORE}secrets/`),
  // `.credentials.json`, `git-credentials`, `my_credentials` and a bare `credentials`.
  new RegExp(`(^|[\\s'"=:/;&|()<>._-])credentials(\\.json)?${AFTER}`),
  /\.workiom-preview-key/,
  /\/proc\/[^\s'"]*environ\b/,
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

// Heads none of whose options writes a file or runs a program.
const ANY_ARGS = new Set(
  'cat head tail wc stat pwd whoami id uname uptime which type cut tr cmp cd true sleep nproc echo ls du df free pgrep lsblk md5sum sha256sum nslookup diff'.split(
    ' '
  )
)

/** The options of a head that only read: single letters, letters that take a value, long names. */
interface Spec {
  flags: string
  valued?: string
  long?: string
}
// Any option not listed here sends the command to the check: rather that than learn each program's way to write or run.
const READ_ONLY: Record<string, Spec> = {
  grep: {
    flags: 'abcEFGhHiIlLnoPqrRsTUvwxzZ0123456789',
    valued: 'efABCmdD',
    long: 'color colour include exclude exclude-dir line-number ignore-case recursive dereference-recursive fixed-strings extended-regexp basic-regexp perl-regexp files-with-matches files-without-match count only-matching word-regexp line-regexp invert-match quiet silent no-messages with-filename no-filename after-context before-context context max-count regexp file byte-offset null'
  },
  // No `-z`/`--search-zip`, `--pre`, `--hostname-bin` or `--hyperlink-format`: they run programs.
  rg: {
    flags: 'abchHiIlLnNopPqsSuUvwxF0123456789.',
    valued: 'ABCmegtTfMjdrE',
    long: 'hidden no-ignore no-ignore-vcs files glob iglob type type-not type-list line-number no-line-number ignore-case smart-case case-sensitive fixed-strings word-regexp count count-matches files-with-matches files-without-match only-matching invert-match max-depth max-count context after-context before-context no-heading heading color json stats sort sortr max-columns follow multiline pcre2 quiet no-filename with-filename column trim null regexp file replace vimgrep'
  },
  sort: {
    flags: 'bdfghiMnRrVucCszm',
    valued: 'ktSo',
    long: 'reverse numeric-sort unique key field-separator human-numeric-sort version-sort ignore-case check output merge stable zero-terminated month-sort general-numeric-sort random-sort dictionary-order ignore-leading-blanks'
  },
  uniq: {
    flags: 'cdDuiz',
    valued: 'fsw',
    long: 'count repeated unique ignore-case skip-fields skip-chars check-chars zero-terminated all-repeated group'
  },
  tree: { flags: 'adlfipshDFCnqNJXtcurvUx', valued: 'LPIo', long: 'du dirsfirst prune gitignore noreport charset filelimit sort' },
  date: { flags: 'uRI', valued: 'drf', long: 'utc universal date reference iso-8601 rfc-3339 rfc-email file' },
  hostname: { flags: 'fsdiIAya', long: 'fqdn short domain ip-address all-ip-addresses' },
  file: { flags: 'bLhkrsNnpi0', valued: 'mfFeP', long: 'mime mime-type brief mime-encoding dereference no-dereference keep-going' },
  ss: {
    flags: 'tulnpax46smoeirwHOZb',
    valued: 'fA',
    long: 'listening tcp udp numeric processes all summary ipv4 ipv6 extended memory info'
  },
  jq: {
    flags: 'rcsneRSMCaj',
    long: 'raw-output compact-output slurp null-input arg argjson exit-status raw-input sort-keys tab indent join-output monochrome-output color-output'
  },
  ps: { flags: 'aAefFlLHjwxNVyMTmZdrg', valued: 'opuUCtsqO', long: 'sort forest no-headers format pid ppid user cols columns' },
  dig: { flags: '46', valued: 'xtpcqb' },
  printf: { flags: '' },
  journalctl: {
    flags: 'fbkrexqam',
    valued: 'unpoSUgt',
    long: 'user system no-pager unit user-unit lines boot dmesg priority reverse output grep follow catalog since until identifier no-hostname disk-usage list-boots quiet all cursor-file output-file pager-end no-full utc'
  }
}

/** Whether every argument of a listed head is one that only reads. */
function readOnly(head: string, args: string[]): boolean {
  if (ANY_ARGS.has(head)) return true
  const spec = Object.hasOwn(READ_ONLY, head) ? READ_ONLY[head] : undefined
  if (!spec) return false
  const long = spec.long?.split(' ') ?? []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (a === '--') break
    if (a === '-' || !a.startsWith('-')) continue
    if (a.startsWith('--')) {
      if (!long.includes(a.slice(2).split('=')[0]!)) return false
      continue
    }
    for (let j = 1; j < a.length; j++) {
      if (spec.valued?.includes(a[j]!)) {
        if (j === a.length - 1) i++
        break
      }
      if (!spec.flags.includes(a[j]!)) return false
    }
  }
  if (head === 'hostname') return operands(args).length === 0
  if (head === 'date') return operands(args, ['-d', '-r', '-f', '--date', '--reference', '--file']).every((x) => x.startsWith('+'))
  // These print the environment, which can hold API keys.
  if (head === 'jq') return !args.some((x) => /\$ENV|\$__loc__|\b(env|import|include|input_filename)\b/.test(x))
  if (head === 'ps') return !args.some((x) => /^[auxwfgljse]*e[auxwfgljse]*$/.test(x))
  return true
}

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish', 'ksh', 'mksh', 'tcsh', 'csh', 'busybox'])
const PKG = new Set(['dnf', 'yum', 'apt', 'apt-get', 'pacman', 'zypper', 'flatpak', 'snap', 'brew'])
const PKG_CHANGE = new Set(['install', 'remove', 'erase', 'upgrade', 'autoremove', 'purge', 'reinstall', 'downgrade', '-S', '-R', '-Syu'])

const isDangerWord = (w: string) => DANGER_WORDS.has(w) || /^mkfs(\.|$)/.test(w)

type Part = 'safe' | 'unknown' | { ask: string }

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

/** Whether `git branch` only lists: any other option or a bare name can create or change a branch. */
function listsBranches(args: string[]): boolean {
  const pattern = args.includes('--list')
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (/^-[arv]+$/.test(a) || /^--(all|remotes|verbose|list|show-current)$/.test(a) || /^--(sort|format)=/.test(a)) continue
    if (/^--(no-)?(merged|contains)(=|$)/.test(a)) {
      if (!a.includes('=') && args[i + 1] !== undefined && !args[i + 1]!.startsWith('-')) i++
      continue
    }
    if (!pattern || a.startsWith('-')) return false
  }
  return true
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
      if (has('--', '-f', '--force', '.') || rest.some((x) => x.startsWith('--pathspec-from-file'))) return { ask: 'git checkout --' }
      // A ref followed by a path overwrites that path.
      return !has('-b', '-B', '--orphan') && operands(rest).length > 1 ? { ask: 'git checkout <ref> <path>' } : 'unknown'
    case 'branch':
      if (has('--delete', '--move', '--force') || rest.some((x) => /^-[A-Za-z]*[dDmMf]/.test(x))) return { ask: 'git branch -D' }
      return listsBranches(rest) ? 'safe' : 'unknown'
    case 'stash':
      return rest[0] === 'drop' || rest[0] === 'clear'
        ? { ask: `git stash ${rest[0]}` }
        : rest[0] === 'list' || rest[0] === 'show'
          ? 'safe'
          : 'unknown'
    case 'tag':
      if (has('-d', '--delete')) return { ask: 'git tag -d' }
      return rest.length === 0 || (has('-l', '--list') && rest.every((x) => !x.startsWith('-') || /^(-l|--list|-n\d*)$/.test(x)))
        ? 'safe'
        : 'unknown'
    case 'update-ref':
      return has('-d') ? { ask: 'git update-ref -d' } : 'unknown'
    case 'worktree':
      return rest[0] === 'remove' || rest[0] === 'prune' ? { ask: `git worktree ${rest[0]}` } : rest[0] === 'list' ? 'safe' : 'unknown'
    case 'remote':
      if (rest.length === 0 || (rest.length === 1 && (rest[0] === '-v' || rest[0] === '--verbose'))) return 'safe'
      return rest.length === 2 && (rest[0] === 'show' || rest[0] === 'get-url') && !rest[1]!.startsWith('-') ? 'safe' : 'unknown'
    case 'config':
      // Listing prints every value, tokens among them.
      // These keys can carry a token in their value.
      return has('--get', '--get-all') &&
        !rest.some((x) => /url|extraheader|credential|token|password|insteadof/i.test(x)) &&
        !has('--list', '-l', '--get-regexp', '--add', '--unset', '--unset-all', '--replace-all')
        ? 'safe'
        : 'unknown'
    case 'reflog':
      if (rest[0] === 'expire' || rest[0] === 'delete' || rest[0] === 'drop') return { ask: `git reflog ${rest[0]}` }
      return rest.length === 0 || rest[0] === 'show' ? 'safe' : 'unknown'
    case 'status':
    case 'log':
    case 'diff':
    case 'show':
    case 'rev-parse':
    case 'ls-files':
    case 'blame':
    case 'describe':
    case 'shortlog':
      return 'safe'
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
  const y = nextOperand()
  const engine = head === 'docker-compose' ? 'docker' : head
  if (compose) {
    const name = `${engine} compose ${x}`
    if (['down', 'rm', 'kill', 'stop'].includes(x ?? '')) return { ask: name }
    // Not `config`: it prints the .env values it fills in.
    return ['ps', 'logs', 'ls', 'images', 'version'].includes(x ?? '') ? 'safe' : 'unknown'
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

/** A shell running a string, or whatever it is fed, runs commands the rules never see. */
function shellPart(head: string, args: string[]): Part {
  if (args.some((x) => x === '--command' || /^-[A-Za-z]*c[A-Za-z]*$/.test(x))) return { ask: `${head} -c` }
  if (args.length === 1 && (args[0] === '--version' || args[0] === '--help')) return 'unknown'
  const fed = args.some((x) => /^-[A-Za-z]*s[A-Za-z]*$/.test(x)) || operands(args, ['-o', '-O', '--rcfile', '--init-file']).length === 0
  return fed ? { ask: `runs a shell on what it is fed (${head})` } : 'unknown'
}

/** `ip addr|route|link`, shown or listed. */
function ipPart(args: string[]): Part {
  let i = 0
  while (/^-(4|6|br|brief|c|color|s|stats|d|details|j|json|p|pretty|o|oneline)$/.test(args[i] ?? '')) i++
  const [object, verb] = args.slice(i)
  const name = object === 'a' || object === 'addr' ? 'addr' : object === 'r' || object === 'route' ? 'route' : object
  if (verb && /^(add|del|delete|change|replace|set|flush|append|restore)$/.test(verb)) return { ask: `ip ${name} ${verb}` }
  return ['addr', 'route', 'link'].includes(name ?? '') && (verb === undefined || verb === 'show' || verb === 'list') ? 'safe' : 'unknown'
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

/** uniq's input and output; a long option's value may be the next word. */
function uniqFiles(args: string[]): string[] {
  const out: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    const long = /^--([a-z-]+)$/.exec(a)?.[1]
    if (a === '--') return [...out, ...args.slice(i + 1)]
    if ((long && ['skip-fields', 'skip-chars', 'check-chars'].some((n) => n.startsWith(long))) || /^-[cdDuiz]*[fsw]$/.test(a)) i++
    else if (a === '-' || !a.startsWith('-')) out.push(a)
  }
  return out
}

const sedOperands = (args: string[]) => operands(args, ['-e', '-f', '--expression', '--file'])
const sedInPlace = (args: string[]) => args.some((x) => /^(-[A-Za-z]*i|--in-place)/.test(x))
const sedScripts = (args: string[]) => {
  const given = optionValues(args, 'e', 'expression')
  return given.length > 0 ? given : sedOperands(args).slice(0, 1)
}

/** Files sed writes: a `w` command or flag in its script, and with `-i` the files it edits. */
function sedWrites(args: string[]): string[] {
  const out = sedScripts(args).flatMap((script) =>
    [...script.matchAll(/(?:^|[;{}\n\d$/!,]|\/[gpiIm\d]*)\s*[wW]\s+([^;\n}]+)/g)].map((m) => m[1]!.trim())
  )
  if (sedInPlace(args)) out.push(...sedOperands(args).slice(optionValues(args, 'e', 'expression').length > 0 ? 0 : 1))
  return out
}

/** Only `sed -n 'Np'` and `sed -n 'N,Mp'` are known to read: a script can write files and run commands. */
function sedPrints(args: string[]): boolean {
  const options = args.filter((x) => x.startsWith('-'))
  return options.length === 1 && /^(-n|--quiet|--silent)$/.test(options[0]!) && /^(\d+|\$)(,(\d+|\$))?p$/.test(sedOperands(args)[0] ?? '')
}

/** Files a command's arguments write. */
function argWrites(head: string, args: string[]): string[] {
  if (head === 'tee') return operands(args)
  if (head === 'sort') return optionValues(args, 'o', 'output')
  if (head === 'tree') return optionValues(args, 'o', 'output')
  if (head === 'uniq') return uniqFiles(args).slice(1, 2)
  if (head === 'sed') return sedWrites(args)
  if (head === 'journalctl')
    return args.flatMap((a, i) => {
      const m = /^--(cursor|output)-file(=(.*))?$/.exec(a)
      return m ? [m[3] ?? args[i + 1] ?? ''] : []
    })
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

// Files a later git, yarn, pnpm, direnv, husky or editor run takes commands from.
const CONFIG_NAMES = ['.gitattributes', '.gitmodules', '.yarnrc', '.yarnrc.yml', '.npmrc', '.envrc', '.pnpmfile.cjs', '.mcp.json']
const CONFIG_DIRS = ['.git', '.husky', '.vscode', '.idea', '.devcontainer', '.claude', '.gemini', '.agents', '.antigravity']
const toolConfig = (p: string) => {
  // A Claude worktree lives under `.claude/`, but its files are the project's.
  const segs = p.replace(/\/\.claude\/worktrees\/[^/]+(?=\/)/g, '').split('/')
  const name = segs[segs.length - 1]!
  // A folder ending in `.git` is a bare repository; `HEAD` and `packed-refs` give one away whatever its name.
  return segs.some((x) => CONFIG_DIRS.includes(x) || x.endsWith('.git')) || [...CONFIG_NAMES, 'HEAD', 'packed-refs'].includes(name)
}
const CONFIG_REASON = 'changes tool config that can run commands'

function writeAsk(w: Word, cwds: Cwds, where: JudgeWhere): string | null {
  if (unreadable(w)) return `writes to a path it cannot read (${w.text})`
  const config = cwds.dirs.map((dir) => absPath(w.text, dir, where.home)).find(toolConfig)
  if (config) return `${CONFIG_REASON} (${config})`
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

// Homes and the folders above them, and /proc, whose links lead anywhere: a read there can reach personal files.
const nearHome = (p: string, where: JudgeWhere) =>
  // `/var/home` is where Fedora Atomic keeps the homes.
  inside(p, where.home) || inside(p, '/var/home') || [where.home, '/home', '/var/home', '/root', '/proc'].some((d) => inside(d, p))
// `~user`, `~+` and `~-` name folders only the shell knows.
const otherTilde = (p: string) => /^~[^/]/.test(p)
const beyond = (p: string, where: JudgeWhere) => !inside(where.folder, p) && !freeWrite(p) && nearHome(p, where)

/** The path an argument may name: the word itself, or what is attached to an option (`--file=/x`, `-f/x`). */
const pathIn = (w: Word): string | null =>
  w.text.startsWith('-') ? (/^-[^=/~.$]*=?((~|\/|\.\.|\$).*)$/.exec(w.text)?.[1] ?? null) : w.text

/** Whether a read-only part may read what is near home but outside the folder, or a path only the shell knows. */
function readsBeyond(part: string, args: Word[], cwds: Cwds, where: JudgeWhere): boolean {
  if (cwds.lost || cwds.dirs.some((dir) => beyond(dir, where))) return true
  // `$'…'`, `$"…"` and numeric escapes spell a path the words do not show.
  if (/\$['"]|\\[x0-7]/.test(part)) return true
  return args.some((w) => {
    // Quotes or backslashes inside a path.
    if (w.raw !== w.text && !/^('[^']*'|"[^"]*")$/.test(w.raw) && /^~|\//.test(w.text)) return true
    const path = pathIn(w)
    if (path === null) return false
    // Before `..` is resolved: behind a /proc link it goes elsewhere.
    if (otherTilde(path) || /^\/+proc\//.test(path)) return true
    if (w.expands && path.replace(/\$\{?HOME\}?/g, '').includes('$')) return true
    // `/h*/u` starts above home whatever the glob matches.
    const fixed = path.split(/\/[^/]*[*?[{]/)[0] || '/'
    if (w.glob && path.startsWith('/') && inside(fixed, where.home) && !inside(where.folder, fixed)) return true
    return cwds.dirs.some((dir) => beyond(absPath(path, dir, where.home), where))
  })
}

/** The first argument that resolves to a secret from where the command may run (`cd /proc/self && cat environ`). */
function resolvesSensitive(args: Word[], cwds: Cwds, where: JudgeWhere): boolean {
  return args.some((w) => {
    const path = pathIn(w)
    if (path === null) return false
    return cwds.dirs.some((dir) => {
      const p = absPath(path, dir, where.home)
      // The folder's own place on disk does not make its files secrets.
      return isSensitiveText(inside(where.folder, p) ? p.slice(where.folder.length) : p, where.home)
    })
  })
}

/** A command inside another one: only its `ask` counts, the outer command goes to the check at best. */
function nestedAsk(command: string, cwds: Cwds, where: JudgeWhere): Part {
  const r = bashVerdict({ command }, where, cwds)
  return r.verdict === 'ask' && r.reason !== UNREADABLE ? { ask: r.reason } : 'unknown'
}

function judgePart(part: string, cwds: Cwds, where: JudgeWhere): Part {
  return judgeWords(scan(part).words, part, cwds, where)
}

function judgeWords(words: Word[], part: string, cwds: Cwds, where: JudgeWhere): Part {
  const { head, args, opaque, script, chdir, writes } = unwrap(words)
  // Where `env -C` goes is not followed: a relative write after it asks.
  const at = chdir === undefined ? cwds : { dirs: [...cwds.dirs, absPath(chdir, cwds.dirs[0]!, where.home)], lost: true }
  for (const file of writes) {
    const why = writeAsk(file, cwds, where)
    if (why) return { ask: why }
  }
  if (script !== undefined) return nestedAsk(script, at, where)
  if (!head) return 'unknown'
  const r = judgeCommand(head, args, words, part, at, where)
  return opaque && r === 'safe' ? 'unknown' : r
}

// Commands that run the command among their arguments, after options of their own too many to follow.
const RUNNERS = new Set([
  'parallel',
  'script',
  'systemd-run',
  'flatpak-spawn',
  'nsenter',
  'unshare',
  'bwrap',
  'firejail',
  'toolbox',
  'distrobox'
])

/**
 * Never read-only. Rather than parse each one's options, every tail of its arguments is judged as the command it may run,
 * and every argument holding a space as a command line. No command to be found (a shell, or stdin's lines) is asked.
 */
function runnerPart(head: string, args: Word[], part: string, cwds: Cwds, where: JudgeWhere): Part {
  const texts = args.map((a) => a.text)
  const unfound: Part = { ask: `${head} running a command it cannot see` }
  if (head === 'toolbox' || head === 'distrobox') {
    if (texts[0] !== 'run' && texts[0] !== 'enter') return 'unknown'
    // `enter` opens a shell unless a command follows `--`.
    if (texts[0] === 'enter' && !texts.includes('--')) return unfound
  }
  const found: Part[] = []
  const line = (script: string) => found.push(nestedAsk(script, cwds, where))
  let rest = head === 'toolbox' || head === 'distrobox' ? args.slice(1) : args
  if (head === 'script') {
    const command = texts.flatMap((a, i) => {
      const m = /^(?:-[A-Za-z]*c|--command=?)(.*)$/.exec(a)
      return m ? [{ text: m[1] || (texts[i + 1] ?? ''), used: m[1] ? [i] : [i, i + 1] }] : []
    })[0]
    if (!command) return unfound
    for (const file of args.filter((a, i) => !command.used.includes(i) && !a.text.startsWith('-'))) {
      const why = writeAsk(file, cwds, where)
      if (why) return { ask: why }
    }
    line(command.text)
    rest = []
  } else if (head === 'parallel') {
    const at = texts.indexOf(':::')
    if (at < 0) return unfound
    const template = args.slice(0, at)
    for (const value of args.slice(at + 1).filter((a) => a.text !== ':::')) {
      line(value.text)
      if (template.length > 0) found.push(judgeWords([...template, value], part, cwds, where))
    }
    rest = template
  } else if (!rest.some((a) => !/^(-.*|\d+)$/.test(a.text))) return unfound
  rest.forEach((a, i) => {
    if (a.text.startsWith('-') || a.text === '.') return
    if (/\s/.test(a.text)) line(a.text)
    else found.push(judgeWords(rest.slice(i), part, cwds, where))
  })
  return found.find((r) => typeof r === 'object') ?? 'unknown'
}

/** The commands `find` runs for what it matches. */
function findRuns(args: Word[]): Word[][] {
  return args.flatMap((a, i) => {
    if (!/^-(exec|execdir|ok|okdir)$/.test(a.text)) return []
    const rest = args.slice(i + 1)
    const end = rest.findIndex((x) => x.text === ';' || x.text === '+')
    return [end < 0 ? rest : rest.slice(0, end)]
  })
}

function judgeCommand(head: string, args: Word[], words: Word[], part: string, cwds: Cwds, where: JudgeWhere): Part {
  const w = [head, ...args.map((a) => a.text)]
  const rest = w.slice(1)
  for (const t of argWrites(head, rest)) {
    const word = args.find((a) => a.text === t) ?? { text: t, raw: t, glob: false, expands: false }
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
  if (RUNNERS.has(head)) return runnerPart(head, args, part, cwds, where)
  if (words.some((x) => hiddenGlob(x, cwds, where))) return { ask: 'may read a secret through a glob' }
  if (['eval', 'xargs', 'exec', 'source', '.'].includes(head)) return { ask: head }
  if (SHELLS.has(head)) return shellPart(head, rest)
  if (head === 'git') return gitPart(rest)
  if (head === 'docker' || head === 'podman' || head === 'docker-compose') return dockerPart(head, rest)
  if (head === 'systemctl') return systemctlPart(w)
  if (head === 'journalctl' && w.some((x) => /^--(vacuum|rotate|flush)/.test(x))) return { ask: 'journalctl --vacuum' }
  if (head === 'gh') return ghPart(w)
  if (PKG.has(head) && rest.some((x) => PKG_CHANGE.has(x))) return { ask: `${head} ${rest.find((x) => PKG_CHANGE.has(x))}` }
  if (['npm', 'pnpm', 'yarn'].includes(head)) {
    if (w[1] === 'publish' || w[1] === 'unpublish') return { ask: `${head} ${w[1]}` }
    // Any yarn run can execute the folder's `yarnPath`.
    if (head === 'yarn') return 'unknown'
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
    for (const run of findRuns(args)) {
      const r = judgeWords(run, part, cwds, where)
      if (typeof r === 'object') return r
    }
    return w.some((x) => /^-(exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/.test(x)) ? 'unknown' : 'safe'
  }
  if (head === 'sed') return sedPrints(rest) ? 'safe' : 'unknown'
  if (head === 'top') return w.includes('-b') ? 'safe' : 'unknown'
  if (head === 'ping') return w.includes('-c') ? 'safe' : 'unknown'
  if (head === 'ip') return ipPart(rest)
  if (head === 'node' || head === 'python3' || head === 'python')
    return w.length === 2 && /^(-v|--version|-V)$/.test(w[1]!) ? 'safe' : 'unknown'
  return readOnly(head, rest) ? 'safe' : 'unknown'
}

const UNREADABLE = 'a command it could not read'

/** `outer` is where the surrounding command may be, when this one is inside it. */
function bashVerdict(input: unknown, where: JudgeWhere, outer?: Cwds): RuleVerdict {
  const o = input as { command?: unknown; cwd?: unknown } | null
  const command = typeof o?.command === 'string' ? o.command : ''
  if (command.trim() === '') return ask(UNREADABLE)
  const cwd = typeof o?.cwd === 'string' && o.cwd.trim() !== '' ? absPath(o.cwd.trim(), where.folder, where.home) : where.folder
  // Without joined lines, empty quotes and backslashes, so `r''m` and `\rm` read as they run.
  const bare = command
    .replace(/\\\n/g, '')
    .replace(/''|""/g, '')
    .replace(/\\(?=[A-Za-z.])/g, '')
  const read = scan(command)
  // Also word by word, so quotes inside a name (`.s"s"h`) do not hide it.
  if ([command, bare, ...[...read.words, ...read.writes, ...read.reads].map((w) => w.text)].some((t) => isSensitiveText(t, where.home)))
    return ask('touches a sensitive file (keys, vault or .env)')
  if (/\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?((\S*\/)?env\s+)?(\S*\/)?(sh|bash|zsh|dash|python3?)\b/.test(bare))
    return ask('runs a downloaded script (curl | sh)')
  const parts = commandParts(command)
  const cwds = cwdsOf(parts, outer ?? { dirs: [cwd], lost: false }, where)
  let unknown = false
  for (const part of parts) {
    const r = judgePart(part, cwds, where)
    if (typeof r === 'object') return ask(r.ask)
    const { head, args } = unwrap(scan(part).words)
    if (resolvesSensitive(args, cwds, where)) return ask('touches a sensitive file (keys, vault or .env)')
    if (r === 'unknown' || (head !== 'cd' && readsBeyond(part, args, cwds, where))) unknown = true
  }
  // Redirections are read from the whole command: the parts drop a leading one and one that stands alone.
  for (const target of read.writes) {
    const why = writeAsk(target, cwds, where)
    if (why) return ask(why)
  }
  // Read targets come from the whole command too, and are judged like a read-only command's arguments.
  if (read.reads.length > 0) {
    if (resolvesSensitive(read.reads, cwds, where)) return ask('touches a sensitive file (keys, vault or .env)')
    if (read.reads.some((r) => readsBeyond(r.raw, [r], cwds, where))) unknown = true
  }
  const inners = substitutions(command)
  // A heredoc, a comment or `$'…'` can throw the quoting off: then every span counts, quoted or not. Once, at the top.
  if (!outer && /<<|(^|[\s;&|()])#|\$'/.test(command)) inners.push(...rawSubstitutions(command))
  for (const inner of new Set(inners)) {
    const r = nestedAsk(inner, cwds, where)
    if (typeof r === 'object') return ask(r.ask)
  }
  // A destructive word anywhere, including inside `$(…)` or quotes, asks: cheaper to ask once than to parse every shell form.
  // After the parts, so a part's fuller reason (`docker rm`, not `rm`) is the one shown.
  const danger = bare
    .split(/[\s;&|()`$<>'"{}]+/)
    // And the words without their quotes, so `"r"m` reads as it runs.
    .concat(read.words.map((w) => w.text))
    .map((t) => t.replace(/^.*\//, ''))
    .find(isDangerWord)
  if (danger) return ask(`runs ${danger}`)
  if (parts.length === 0 && read.reads.length === 0) return ask(UNREADABLE)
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
      const config = abs.find(toolConfig)
      if (config) return ask(`${CONFIG_REASON} (${config})`)
      const out = abs.find((p) => !inside(where.folder, p))
      return out ? ask(`edits ${out}, outside the folder`) : allow('edit inside the folder')
    }
    case 'AcpRead': {
      const paths = pathsOf(call.input)
      if (!paths || paths.length === 0) return CHECK
      const abs = paths.map((p) => absPath(p, where.folder, where.home))
      if (abs.some((p) => isSensitiveText(p, where.home))) return ask('reads a sensitive file')
      if (paths.some(otherTilde)) return CHECK
      return abs.some((p) => beyond(p, where)) ? CHECK : allow('read inside the folder or away from home')
    }
    case 'AcpFetch':
      return CHECK
    default:
      return ask('a kind of call Auto does not judge')
  }
}
