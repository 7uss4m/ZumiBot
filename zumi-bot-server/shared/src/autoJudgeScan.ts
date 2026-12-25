/**
 * Reads a shell command for autoJudgeRules.ts: its words, what it redirects into, and where its `cd`s can put it.
 * Pure: no `node:` imports.
 */
export interface JudgeWhere {
  folder: string
  home: string
}

/** An absolute, normalised path: `~` and `$HOME` expanded, a relative one resolved against `base`. */
export function absPath(p: string, base: string, home: string): string {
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
export const inside = (folder: string, p: string) => p === folder || p.startsWith(`${folder.replace(/\/+$/, '')}/`)
// Scratch places a write may go besides the folder: never asked for.
export const freeWrite = (p: string) => p === '/dev/null' || p === '/tmp' || p.startsWith('/tmp/')

/** One shell word, unquoted. `glob` and `expands` tell what the shell would still rewrite. */
export interface Word {
  text: string
  /** As typed, quotes and backslashes included. */
  raw: string
  glob: boolean
  expands: boolean
}

/** End of the `$'…'` starting at `i`: a backslash escapes, the quote included. */
function ansiEnd(s: string, i: number): number {
  for (let j = i + 2; j < s.length; j++) {
    if (s[j] === '\\') j++
    else if (s[j] === "'") return j + 1
  }
  return s.length
}

/** The next backtick from `i` that no backslash escapes. */
function tickEnd(s: string, i: number): number {
  for (let j = i; j < s.length; j++) {
    if (s[j] === '\\') j++
    else if (s[j] === '`') return j
  }
  return s.length
}

// Inside backticks `\``, `\$` and `\\` stand for the character itself, which is how they nest.
const unescapeTicks = (s: string) => s.replace(/\\([`$\\])/g, '$1')

/** End of the `(…)` whose `(` is at `i`; a parenthesis in quotes does not count. */
function groupEnd(s: string, i: number): number {
  for (let depth = 0; i < s.length; i++) {
    const c = s[i]
    if (c === '\\') i++
    else if (c === '$' && s[i + 1] === "'") i = ansiEnd(s, i) - 1
    else if (c === "'" || c === '"') {
      const j = s.indexOf(c, i + 1)
      if (j >= 0) i = j
    } else if (c === '(') depth++
    else if (c === ')' && --depth === 0) return i + 1
  }
  return s.length
}

/** The commands inside `$(…)`, backticks and `<(…)`/`>(…)`, outermost only. Single quotes keep them from running. */
export function substitutions(s: string): string[] {
  const out: string[] = []
  let quoted = false
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!
    if (c === '\\') i++
    else if (c === '"') quoted = !quoted
    else if (c === '$' && s[i + 1] === "'" && !quoted) i = ansiEnd(s, i) - 1
    else if (c === "'" && !quoted) {
      const j = s.indexOf("'", i + 1)
      if (j >= 0) i = j
    } else if (c === '`') {
      const j = tickEnd(s, i + 1)
      out.push(unescapeTicks(s.slice(i + 1, j)))
      i = j
    } else if (s[i + 1] === '(' && (c === '$' || (!quoted && (c === '<' || c === '>')))) {
      const end = groupEnd(s, i + 1)
      out.push(s.slice(i + 2, s[end - 1] === ')' ? end - 1 : end))
      i = end - 1
    }
  }
  return out.filter((x) => x.trim() !== '')
}

/**
 * Every `$(…)`, `<(…)`, `>(…)` and backtick span in the text, quotes ignored: for a command whose heredoc, comment or `$'…'` may hide one
 * from `substitutions`. Each backtick is paired with the next, as which one opens cannot be told.
 */
export function rawSubstitutions(s: string): string[] {
  const out: string[] = []
  for (let i = 0; i < s.length; i++) {
    if ((s[i] === '$' || s[i] === '<' || s[i] === '>') && s[i + 1] === '(') {
      const end = groupEnd(s, i + 1)
      out.push(s.slice(i + 2, s[end - 1] === ')' ? end - 1 : end))
    } else if (s[i] === '`' && s[i - 1] !== '\\') out.push(unescapeTicks(s.slice(i + 1, tickEnd(s, i + 1))))
  }
  return [...new Set(out)].filter((x) => x.trim() !== '')
}

/**
 * The words of a command and the files its redirections write and read, quote-aware. Heredoc bodies and comments are skipped. What
 * sits inside `$(…)` or backticks stays part of its word: such a command is never allowed anyway.
 */
export function scan(s: string): { words: Word[]; writes: Word[]; reads: Word[] } {
  const words: Word[] = []
  const writes: Word[] = []
  const reads: Word[] = []
  const heredocs: string[] = []
  let cur: Word | null = null
  let next: 'word' | 'write' | 'read' | 'text' | 'heredoc' = 'word'
  let start = 0
  const word = (): Word => {
    if (!cur) start = i
    return (cur ??= { text: '', raw: '', glob: false, expands: false })
  }
  const flush = (): void => {
    if (!cur) return
    cur.raw = s.slice(start, i)
    if (next === 'write') writes.push(cur)
    else if (next === 'heredoc') heredocs.push(cur.text)
    else if (next === 'read') reads.push(cur)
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
      take(Math.min(tickEnd(s, i + 1) + 1, s.length))
    } else if (c === '$' && n === "'") {
      take(ansiEnd(s, i))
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
      next = op === '<<' || op === '<<-' ? 'heredoc' : op === '<<<' ? 'text' : op === '<' || op === '<&' ? 'read' : 'write'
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
  return { words, writes, reads }
}

/** The arguments that are not options; `valued` names the options whose value is the next argument. */
export function operands(args: string[], valued: string[] = []): string[] {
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
export function optionValues(args: string[], short: string | null, long: string): string[] {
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

/** Where a command may be running: every folder a `cd` in it could reach. `lost` once one cannot be followed. */
export interface Cwds {
  dirs: string[]
  lost: boolean
}

interface Wrapper {
  /** Options that take the next word. */
  valued?: string[]
  /** Words of its own before the command. */
  operands?: number
  /** It does something of its own, so the command is never just read-only. */
  opaque?: boolean
}
// Commands that run the command after them.
const WRAPPERS: Record<string, Wrapper> = {
  timeout: { valued: ['-s', '--signal', '-k', '--kill-after'], operands: 1 },
  nice: { valued: ['-n', '--adjustment'] },
  ionice: { valued: ['-c', '-n', '-p', '--class', '--classdata', '--pid'] },
  stdbuf: { valued: ['-i', '-o', '-e'] },
  env: { valued: ['-u', '--unset'] },
  nohup: {},
  time: {},
  command: {},
  builtin: {},
  busybox: { opaque: true },
  setsid: { opaque: true },
  unbuffer: { opaque: true },
  watch: { valued: ['-n', '--interval', '-q', '--equexit'], opaque: true },
  flock: { valued: ['-w', '--timeout', '-E', '--conflict-exit-code'], operands: 1, opaque: true },
  strace: { valued: ['-e', '-p', '-s', '-u', '-E', '-S', '-P', '-a', '-b', '-I', '-X'], opaque: true },
  chrt: { valued: ['-T', '-P', '-D'], operands: 1, opaque: true },
  taskset: { operands: 1, opaque: true }
}

export interface Unwrapped {
  head: string
  args: Word[]
  opaque: boolean
  /** The folder `env -C` moves the command to. */
  chdir?: string
  /** A command handed over as one string (`env -S`, `flock -c`, `watch`). */
  script?: string
  /** Files the wrapper itself writes. */
  writes: Word[]
}

/** The command a part really runs: wrappers dropped, then its name without a path. */
export function unwrap(words: Word[]): Unwrapped {
  let w = words
  let opaque = false
  const writes: Word[] = []
  let chdir: string | undefined
  const handed = (script: string): Unwrapped => ({ head: '', args: [], opaque: true, script, chdir, writes })
  // Most wrappers change nothing about what runs: judge the command they wrap.
  while (w.length > 1) {
    const name = w[0]!.text.replace(/^.*\//, '')
    if (!Object.hasOwn(WRAPPERS, name)) break
    const spec = WRAPPERS[name]!
    let own = spec.operands ?? 0
    let exec = false
    opaque ||= spec.opaque === true
    w = w.slice(1)
    while (w.length > 0) {
      const t = w[0]!.text
      const next = w[1]?.text ?? ''
      const moved = name === 'env' ? /^(?:-[iv0]*C|--chdir=?)(.*)$/.exec(t) : null
      if (moved) {
        chdir = moved[1] || next
        opaque = true
        w = w.slice(moved[1] ? 1 : 2)
        continue
      }
      const split = name === 'env' ? /^(?:-[iv0]*S|--split-string=?)(.*)$/s.exec(t) : null
      if (split) return handed([split[1] || next, ...w.slice(split[1] ? 1 : 2).map((x) => x.text)].join(' '))
      if (name === 'flock' && (t === '-c' || t === '--command')) return handed(next)
      const out = name === 'strace' ? /^(?:-o|--output=?)(.*)$/.exec(t) : null
      if (out) {
        const file = out[1] ? { ...w[0]!, text: out[1] } : w[1]
        if (file) writes.push(file)
        w = w.slice(out[1] ? 1 : 2)
        continue
      }
      if (name === 'watch' && (t === '-x' || t === '--exec')) exec = true
      if (spec.valued?.includes(t)) w = w.slice(2)
      else if (t.startsWith('-') || /^[A-Za-z_]\w*=/.test(t)) w = w.slice(1)
      else if (own > 0) {
        own--
        w = w.slice(1)
      } else break
    }
    // watch hands its words to a shell as one line.
    if (name === 'watch' && !exec) return handed(w.map((x) => x.text).join(' '))
  }
  return { head: (w[0]?.text ?? '').replace(/^.*\//, ''), args: w.slice(1), opaque, chdir, writes }
}

/** Whether only the shell knows which path this word becomes. */
export const unreadable = (w: Word) => w.glob || w.expands || /[$`*?[{]/.test(w.text) || /^~[^/]/.test(w.text)

/** Collects the folders the parts `cd` into. All parts are judged against all of them: parts lose their order and repeats. */
export function cwdsOf(parts: string[], start: Cwds, where: JudgeWhere): Cwds {
  const cwds: Cwds = { ...start }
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
