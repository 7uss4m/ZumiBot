/** Deterministic scan of a Mini-App's code and data for secrets and private details, before it is shared. */
import type { ShareIssue } from './miniAppShare'

type Call = 'readFile' | 'sendPrompt' | 'runWorkflow' | 'ask' | 'data' | 'state'

/** First four characters, so the owner can recognize a finding without the report leaking it. */
export function mask(s: string): string {
  return s.length <= 4 ? '…' : `${s.slice(0, 4)}…`
}

function fnv1a(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(16).padStart(8, '0')
}

interface Rule {
  title: string
  re: RegExp
  fix: string
}

const SECRET_FIX = 'Remove it from the app, revoke the credential, and read it on the server instead.'

const SECRET_RULES: Rule[] = [
  { title: 'Anthropic API key', re: /sk-ant-[A-Za-z0-9_-]{10,}/g, fix: SECRET_FIX },
  { title: 'API key (sk-)', re: /\bsk-[A-Za-z0-9]{20,}/g, fix: SECRET_FIX },
  { title: 'GitHub token', re: /\bgh[pousr]_[A-Za-z0-9]{30,}/g, fix: SECRET_FIX },
  { title: 'Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/g, fix: SECRET_FIX },
  { title: 'AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/g, fix: SECRET_FIX },
  { title: 'JSON web token', re: /\beyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, fix: SECRET_FIX },
  { title: 'Private key', re: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/g, fix: SECRET_FIX },
  { title: 'Hardcoded password', re: /\b(?:passwd|password|pwd)\s*[:=]\s*["'][^"'\s]{4,}["']/gi, fix: SECRET_FIX },
  // A long random value shortly after a key-like name.
  {
    title: 'High-entropy value after a key name',
    re: /(?:key|secret|token|passwd|password|auth)[^A-Za-z0-9]{0,20}[A-Za-z0-9_\-+/=]{32,}/gi,
    fix: SECRET_FIX
  }
]

// Bounded parts and a left boundary: an unbounded form backtracks quadratically on long runs.
const EMAIL_RE = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})+/g

const INTERNAL_RULES: Rule[] = [
  {
    title: 'Private network address',
    re: /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/g,
    fix: 'Remove the address; a shared app is open to anyone with the link.'
  },
  {
    title: 'Local address',
    re: /\b(?:localhost|127\.0\.0\.1)(?::\d+)?/g,
    fix: 'Remove the address; it only means something on your machine.'
  },
  { title: 'Local file path', re: /\/(?:home|Users)\/[\w.-]+\//g, fix: 'Remove the path; it reveals your machine and user name.' }
]

const EMAIL_FIX = 'Remove the address, or confirm it is meant to be public.'

function run(text: string, rule: Rule, severity: ShareIssue['severity'], where: 'code' | 'data', out: ShareIssue[], seen: Set<string>) {
  for (const m of text.matchAll(rule.re)) {
    const detail = `Found "${mask(m[0])}"`
    const fp = `${rule.title}|${mask(m[0])}|${fnv1a(m[0])}` // the full match is only hashed, never stored
    if (seen.has(fp)) continue
    seen.add(fp)
    out.push({ severity, title: rule.title, detail, fix: rule.fix, source: 'scan', where, fp })
  }
}

const CALL_RE = /\bzumi\s*\.\s*(readFile|sendPrompt|runWorkflow|ask|data|state)\b/g
const OFF_IN_SHARE: Call[] = ['readFile', 'ask', 'sendPrompt', 'runWorkflow']

/** The `zumi.*` bridge calls the code uses, in order of first use. */
export function bridgeCalls(code: string): Call[] {
  const out: Call[] = []
  for (const m of code.matchAll(CALL_RE)) if (!out.includes(m[1] as Call)) out.push(m[1] as Call)
  return out
}

export function scanCode(code: string): ShareIssue[] {
  const out: ShareIssue[] = []
  const seen = new Set<string>()
  for (const r of SECRET_RULES) run(code, r, 'high', 'code', out, seen)
  for (const r of INTERNAL_RULES) run(code, r, 'medium', 'code', out, seen)
  run(code, { title: 'Email address', re: EMAIL_RE, fix: EMAIL_FIX }, 'medium', 'code', out, seen)
  for (const c of bridgeCalls(code).filter((c) => OFF_IN_SHARE.includes(c)))
    out.push({
      severity: 'low',
      title: `Uses zumi.${c}, which is off in a shared app`,
      detail: `The code calls zumi.${c}; visitors of a shared app cannot use it.`,
      fix: `Remove the call, or leave it knowing it will fail for visitors.`,
      source: 'scan',
      where: 'code'
    })
  return out
}

const KEYISH = /key|secret|token|passwd|password|auth/i
const LONG_VALUE = /^[A-Za-z0-9_\-+/=]{32,}$/
const MAX_NODES = 20_000
const TOO_BIG_TITLE = 'Data too large or deep to scan'
const TOO_BIG_FP = 'data-too-large-or-deep'

/** Replaces every secret-shaped match in `text` with its masked form, for text a model wrote that may quote one. */
export function maskSecrets(text: string): string {
  let out = text
  for (const r of SECRET_RULES) out = out.replace(r.re, (m) => mask(m))
  return out
}

/** Scans the app's stored data (parsed JSON) the same way, keeping details masked. */
export function scanData(value: unknown): ShareIssue[] {
  const out: ShareIssue[] = []
  const seen = new Set<string>()
  let budget = MAX_NODES
  let cut = false
  const entropy = SECRET_RULES[SECRET_RULES.length - 1]
  const visit = (v: unknown, key: string, depth: number): void => {
    if (budget-- <= 0 || depth > 40) {
      cut = true
      return
    }
    if (typeof v === 'string') {
      for (const r of SECRET_RULES.slice(0, -1)) run(v, r, 'high', 'data', out, seen)
      if (KEYISH.test(key) && LONG_VALUE.test(v)) run(v, { ...entropy, re: /[\s\S]+/g }, 'high', 'data', out, seen)
      run(v, { title: 'Email address', re: EMAIL_RE, fix: EMAIL_FIX }, 'medium', 'data', out, seen)
    } else if (Array.isArray(v)) {
      for (const x of v) visit(x, key, depth + 1)
    } else if (typeof v === 'object' && v !== null) {
      for (const [k, x] of Object.entries(v)) visit(x, k, depth + 1)
    }
  }
  visit(value, '', 0)
  if (cut) {
    // Fail closed: what the walk skipped is unchecked, so every caller sees a high finding (a link pauses, a review shows it).
    out.push({
      severity: 'high',
      title: TOO_BIG_TITLE,
      detail: 'Part of the data was not checked for secrets.',
      fix: 'Shrink or flatten the data so it can be checked, or accept it knowing part of it was not scanned.',
      source: 'scan',
      where: 'data',
      fp: TOO_BIG_FP
    })
    // The text form is bounded by the feed's size cap: still look for secrets in what the walk skipped.
    try {
      const text = JSON.stringify(value) ?? ''
      for (const r of SECRET_RULES.slice(0, -1)) run(text, r, 'high', 'data', out, seen)
    } catch {
      /* the finding above already stands */
    }
  }
  return out
}

/** A stable key per data finding (title, masked match and a hash of the full match): tells new findings from reviewed ones. */
export function dataFingerprints(issues: ShareIssue[]): string[] {
  return [...new Set(issues.map((i) => i.fp ?? `${i.title}|${i.detail}`))].sort()
}
