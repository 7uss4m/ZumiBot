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
export function scan(s: string): { words: Word[]; writes: Word[] } {
  const words: Word[] = []
  const writes: Word[] = []
  const heredocs: string[] = []
  let cur: Word | null = null
  let next: 'word' | 'write' | 'read' | 'heredoc' = 'word'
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

// Wrappers that run the command after them, each with its options that take the next word.
const WRAPPERS: Record<string, string[]> = {
  timeout: ['-s', '--signal', '-k', '--kill-after'],
  nice: ['-n', '--adjustment'],
  ionice: ['-c', '-n', '-p', '--class', '--classdata', '--pid'],
  stdbuf: ['-i', '-o', '-e'],
  env: ['-u', '--unset'],
  nohup: [],
  time: [],
  command: [],
  builtin: []
}

/** The command a part really runs: wrappers dropped, then its name without a path. */
export function unwrap(words: Word[]): { head: string; args: Word[] } {
  let w = words
  // A wrapper changes nothing about what runs: judge the command it wraps.
  while (w.length > 1 && Object.hasOwn(WRAPPERS, w[0]!.text)) {
    const name = w[0]!.text
    w = w.slice(1)
    while (w.length > 0) {
      const t = w[0]!.text
      // `env -C <dir>` also moves the command, which is not followed here.
      if (name === 'env' && /^(-C|--chdir)/.test(t)) return { head: '', args: [] }
      if (WRAPPERS[name]!.includes(t)) w = w.slice(2)
      else if (t.startsWith('-') || /^\d+(\.\d+)?[smhd]?$/.test(t) || /^[A-Za-z_]\w*=/.test(t)) w = w.slice(1)
      else break
    }
  }
  return { head: (w[0]?.text ?? '').replace(/^.*\//, ''), args: w.slice(1) }
}

/** Whether only the shell knows which path this word becomes. */
export const unreadable = (w: Word) => w.glob || w.expands || /[$`*?[{]/.test(w.text) || /^~[^/]/.test(w.text)

/** Collects the folders the parts `cd` into. All parts are judged against all of them: parts lose their order and repeats. */
export function cwdsOf(parts: string[], start: string, where: JudgeWhere): Cwds {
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
