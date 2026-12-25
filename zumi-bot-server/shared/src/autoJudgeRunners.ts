import { absPath, operands, optionValues, unwrap, type Cwds, type JudgeWhere, type Word } from './autoJudgeScan'

/**
 * Commands that run another command (wrappers, shells, runners, `find -exec`), for autoJudgeRules.ts: the inner command is
 * judged by the same rules, handed in as `Judge`. Pure: no `node:` imports.
 */
export type Part = 'safe' | 'unknown' | { ask: string }

export const UNREADABLE = 'a command it could not read'

export interface Judge {
  where: JudgeWhere
  /** The rules for one command that runs nothing else. */
  command(head: string, args: Word[], words: Word[], part: string, cwds: Cwds): Part
  /** The verdict on a whole command line run from `cwds`. */
  line(command: string, cwds: Cwds): { verdict: 'allow' | 'ask' | 'check'; reason?: string }
  /** Why writing this file must be asked, or null. */
  write(file: Word, cwds: Cwds): string | null
}

/** A command inside another one: only its `ask` counts, the outer command goes to the check at best. */
export function nestedAsk(command: string, cwds: Cwds, judge: Judge): Part {
  const r = judge.line(command, cwds)
  return r.verdict === 'ask' && r.reason !== UNREADABLE ? { ask: r.reason ?? UNREADABLE } : 'unknown'
}

/** One command's words: wrappers dropped, then judged. */
export function judgeWords(words: Word[], part: string, cwds: Cwds, judge: Judge): Part {
  const { head, args, opaque, script, chdir, writes } = unwrap(words)
  // Where `env -C` goes is not followed: a relative write after it asks.
  const at = chdir === undefined ? cwds : { dirs: [...cwds.dirs, absPath(chdir, cwds.dirs[0]!, judge.where.home)], lost: true }
  for (const file of writes) {
    const why = judge.write(file, cwds)
    if (why) return { ask: why }
  }
  if (script !== undefined) return nestedAsk(script, at, judge)
  if (!head) return 'unknown'
  const r = judge.command(head, args, words, part, at)
  return opaque && r === 'safe' ? 'unknown' : r
}

/** The commands `find` runs for what it matches. */
export function findRuns(args: Word[]): Word[][] {
  return args.flatMap((a, i) => {
    if (!/^-(exec|execdir|ok|okdir)$/.test(a.text)) return []
    const rest = args.slice(i + 1)
    const end = rest.findIndex((x) => x.text === ';' || x.text === '+')
    return [end < 0 ? rest : rest.slice(0, end)]
  })
}

/** A shell running a string, or whatever it is fed, runs commands the rules never see. */
export function shellPart(head: string, args: string[]): Part {
  if (args.some((x) => x === '--command' || /^-[A-Za-z]*c[A-Za-z]*$/.test(x))) return { ask: `${head} -c` }
  if (args.length === 1 && (args[0] === '--version' || args[0] === '--help')) return 'unknown'
  const fed = args.some((x) => /^-[A-Za-z]*s[A-Za-z]*$/.test(x)) || operands(args, ['-o', '-O', '--rcfile', '--init-file']).length === 0
  return fed ? { ask: `runs a shell on what it is fed (${head})` } : 'unknown'
}

// ssh's options that take a value.
const SSH_VALUED = 'BbcDEeFIiJLlmOoPpQRSWw'

/** `ssh host` opens a session; anything after the host runs there, where no rule can judge it. */
function sshPart(args: string[]): Part {
  // These options run a command on this machine.
  if (args.some((x) => /(ProxyCommand|LocalCommand|KnownHostsCommand)/i.test(x))) return { ask: 'ssh option that runs a command' }
  let host = false
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (a.startsWith('-') && a !== '--') {
      const at = [...a].findIndex((c, j) => j > 0 && SSH_VALUED.includes(c))
      if (at === a.length - 1) i++
    } else if (a !== '--') {
      if (host) return { ask: 'runs a command on another machine' }
      host = true
    }
  }
  return 'unknown'
}

// Commands that run the command among their arguments, after options of their own too many to follow.
const RUNNERS = new Set(
  'parallel script systemd-run systemd-inhibit setpriv prlimit ltrace direnv ssh flatpak-spawn nsenter unshare bwrap firejail toolbox distrobox'.split(
    ' '
  )
)

export const isRunner = (head: string) => RUNNERS.has(head)

/**
 * Never read-only. Rather than parse each one's options, every tail of its arguments is judged as the command it may run,
 * and every argument holding a space as a command line. No command to be found (a shell, or stdin's lines) is asked.
 */
export function runnerPart(head: string, args: Word[], part: string, cwds: Cwds, judge: Judge): Part {
  const texts = args.map((a) => a.text)
  const unfound: Part = { ask: `${head} running a command it cannot see` }
  if (head === 'ssh') return sshPart(texts)
  if (head === 'toolbox' || head === 'distrobox') {
    if (texts[0] !== 'run' && texts[0] !== 'enter') return 'unknown'
    // `enter` opens a shell unless a command follows `--`.
    if (texts[0] === 'enter' && !texts.includes('--')) return unfound
  }
  // Only `direnv exec <dir> <command>` runs a command of the caller's.
  if (head === 'direnv' && texts[0] !== 'exec') return 'unknown'
  const found: Part[] = []
  const line = (script: string) => found.push(nestedAsk(script, cwds, judge))
  let rest = args.slice(head === 'direnv' ? 2 : head === 'toolbox' || head === 'distrobox' ? 1 : 0)
  if (head === 'ltrace') {
    for (const file of optionValues(texts, 'o', 'output')) {
      const why = judge.write({ text: file, raw: file, glob: false, expands: false }, cwds)
      if (why) return { ask: why }
    }
  }
  if (head === 'script') {
    const command = texts.flatMap((a, i) => {
      const m = /^(?:-[A-Za-z]*c|--command=?)(.*)$/.exec(a)
      return m ? [{ text: m[1] || (texts[i + 1] ?? ''), used: m[1] ? [i] : [i, i + 1] }] : []
    })[0]
    if (!command) return unfound
    for (const file of args.filter((a, i) => !command.used.includes(i) && !a.text.startsWith('-'))) {
      const why = judge.write(file, cwds)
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
      if (template.length > 0) found.push(judgeWords([...template, value], part, cwds, judge))
    }
    rest = template
  } else if (!rest.some((a) => !/^(-.*|\d+)$/.test(a.text))) return unfound
  rest.forEach((a, i) => {
    if (a.text.startsWith('-') || a.text === '.') return
    if (/\s/.test(a.text)) line(a.text)
    else found.push(judgeWords(rest.slice(i), part, cwds, judge))
  })
  return found.find((r) => typeof r === 'object') ?? 'unknown'
}
