import type { PatchHunk } from './files'
import type { GitChangeKind, GitDiffScope } from './types'

// Pure, like gitChanges.ts: the server builds and checks a tour with it, the frontend draws one.

export const TOUR_STOPS_MAX = 12
/** Diff text one call may read, in characters. Whole files only: one that does not fit is left out and listed. */
export const TOUR_INPUT_MAX = 240_000
/** One file's diff; a bigger one would crowd out the rest of the change. */
export const TOUR_FILE_MAX = 40_000
/** A hunk longer than this is cut into pieces, so a stop can show part of a new file. */
export const TOUR_HUNK_LINES = 120
const HUNK_MIN = 40

export const TOUR_SUMMARY_MAX = 800
export const TOUR_TITLE_MAX = 90
export const TOUR_TEXT_MAX = 700
export const TOUR_CHECK_MAX = 400

/** The reading order: what the rest is built on first, tests and docs last. */
export const TOUR_LAYERS = ['core', 'logic', 'ui', 'tests', 'docs'] as const
export type TourLayer = (typeof TOUR_LAYERS)[number]

export type TourSkip =
  'secret' | 'lockfile' | 'generated' | 'binary' | 'too-big' | 'over-cap' | 'submodule' | 'unreadable' | 'no-text-change'

export interface TourLeftOut {
  path: string
  reason: TourSkip
}

/** A piece of the real diff under the id the model names it by. */
export interface TourHunk {
  id: string
  path: string
  from?: string
  kind: GitChangeKind
  hunk: PatchHunk
}

export interface TourStop {
  title: string
  layer: TourLayer
  what: string
  why: string | null // null: the chat does not state a reason
  check?: string
  hunkIds: string[]
}

export interface TourCoverage {
  /** Files the model read that no stop shows. */
  uncovered: string[]
  /** Files a stop shows only some hunks of. */
  partly: { path: string; shown: number; total: number }[]
}

export interface DiffTour extends TourCoverage {
  scope: GitDiffScope
  fingerprint: string
  at: number
  summary: string
  stops: TourStop[]
  hunks: TourHunk[] // those the stops show, as they were when the tour was made
  leftOut: TourLeftOut[] // never read
  files: number // every changed file, left out or not
  chatCut: boolean // older or longer chat text did not fit
}

/** What the panel shows for one chat and scope. */
export interface TourView {
  scope: GitDiffScope
  running: boolean
  otherRunning: boolean // the chat's one running tour is the other scope's
  error: string | null
  tour: DiffTour | null
  stale: boolean // the code is no longer what the tour read, or that could not be checked
}

const SECRET_NAMES: readonly RegExp[] = [
  /^\.env(\..*)?$/,
  /\.env$/,
  /^\.envrc$/,
  /\.(pem|key|p12|pfx|jks|keystore|kdbx|ppk|tfvars|tfstate)$/,
  /\.tfvars\.json$/,
  /^id_(rsa|dsa|ecdsa|ed25519)/,
  /^[._](npmrc|netrc|pgpass|pypirc|htpasswd|git-credentials)$/,
  /^\.?credentials(\.(json|ya?ml|toml|ini|txt|csv))?$/,
  /^\.?secrets?(\.(json|ya?ml|toml|ini|txt|env))?$/,
  /^service[-_]?account.*\.json$/
]
const SECRET_DIRS = /(^|\/)\.(ssh|aws|gnupg|kube|docker|password-store)\//

const LOCKFILES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
  'deno.lock',
  'cargo.lock',
  'poetry.lock',
  'uv.lock',
  'pipfile.lock',
  'gemfile.lock',
  'composer.lock',
  'podfile.lock',
  'pubspec.lock',
  'mix.lock',
  'flake.lock',
  'go.sum',
  'packages.lock.json',
  'gradle.lockfile'
])
const GENERATED =
  /(^|\/)(node_modules|dist|coverage|__generated__|__snapshots__|__pycache__|\.next)\/|\.min\.(js|css|mjs)$|\.(js|css|mjs)\.map$|\.generated\.[^/]+$|\.pb\.go$|_pb2(_grpc)?\.py$|\.g\.dart$|\.snap$/

const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

function secretPath(path: string): boolean {
  const p = path.toLowerCase()
  return SECRET_DIRS.test(p) || SECRET_NAMES.some((re) => re.test(baseName(p)))
}

/** Why a file is left out by its name alone, before any of it is read; null to read it. */
export function skipReason(path: string, from?: string): 'secret' | 'lockfile' | 'generated' | null {
  if (secretPath(path) || (from !== undefined && secretPath(from))) return 'secret'
  const p = path.toLowerCase()
  if (LOCKFILES.has(baseName(p))) return 'lockfile'
  return GENERATED.test(p) ? 'generated' : null
}

/** A file that says at its top that a tool wrote it. */
export function generatedText(text: string): boolean {
  return /@generated\b|code generated .*do not edit/i.test(text.slice(0, 1000))
}

/** Which files get the input cap first: source, then tests, then docs. */
export function readingRank(path: string): 0 | 1 | 2 {
  const p = path.toLowerCase()
  if (/(^|\/)docs?\/|\.(md|mdx|rst|adoc|txt)$/.test(p)) return 2
  return /(^|\/)(tests?|__tests__|spec|e2e|fixtures)\/|[._-](test|spec|e2e)\.[^/]+$|_test\.[^/]+$/.test(p) ? 1 : 0
}

/** A long hunk in pieces of at most `max` lines, cut after a blank line where there is one. No line is lost. */
export function splitHunk(h: PatchHunk, max = TOUR_HUNK_LINES): PatchHunk[] {
  if (h.lines.length <= max) return [h]
  const out: PatchHunk[] = []
  // A side with no lines at all starts at 0, as diffLines writes it.
  let oldNo = Math.max(1, h.oldStart)
  let newNo = Math.max(1, h.newStart)
  for (let at = 0; at < h.lines.length;) {
    let end = Math.min(h.lines.length, at + max)
    if (end < h.lines.length)
      for (let i = end; i > at + HUNK_MIN; i--)
        if (h.lines[i - 1].slice(1).trim() === '') {
          end = i
          break
        }
    const lines = h.lines.slice(at, end)
    const oldLines = lines.filter((l) => l[0] !== '+').length
    const newLines = lines.filter((l) => l[0] !== '-').length
    out.push({ oldStart: oldLines === 0 ? 0 : oldNo, oldLines, newStart: newLines === 0 ? 0 : newNo, newLines, lines })
    oldNo += oldLines
    newNo += newLines
    at = end
  }
  return out
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function text(v: unknown, max: number): string {
  if (typeof v !== 'string') return ''
  const chars = [...v.trim()]
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : chars.join('')
}

/**
 * The model's answer, reduced to what can be trusted: hunk ids we gave it, each shown once, and capped text. A reason counts
 * only when it names a chat message we gave. Null when no stop is left.
 */
export function validateTour(
  raw: unknown,
  given: { hunks: readonly TourHunk[]; messages: readonly string[] }
): { summary: string; stops: TourStop[] } | null {
  if (!isObj(raw) || !Array.isArray(raw.stops)) return null
  const known = new Map(given.hunks.map((h) => [h.id, h]))
  const used = new Set<string>()
  const stops: TourStop[] = []
  for (const s of raw.stops as unknown[]) {
    if (stops.length >= TOUR_STOPS_MAX) break
    if (!isObj(s)) continue
    const what = text(s.what, TOUR_TEXT_MAX)
    if (what === '') continue
    const hunkIds: string[] = []
    for (const id of Array.isArray(s.hunks) ? (s.hunks as unknown[]) : []) {
      if (typeof id !== 'string' || !known.has(id) || used.has(id)) continue
      used.add(id)
      hunkIds.push(id)
    }
    if (hunkIds.length === 0) continue
    const why = typeof s.whyFrom === 'string' && given.messages.includes(s.whyFrom) ? text(s.why, TOUR_TEXT_MAX) : ''
    const check = text(s.check, TOUR_CHECK_MAX)
    stops.push({
      title: text(s.title, TOUR_TITLE_MAX) || baseName(known.get(hunkIds[0])!.path),
      layer: TOUR_LAYERS.find((l) => l === s.layer) ?? 'logic',
      what,
      why: why === '' ? null : why,
      ...(check === '' ? {} : { check }),
      hunkIds
    })
  }
  if (stops.length === 0) return null
  // Array sort is stable, so the model's own order holds inside a layer.
  stops.sort((a, b) => TOUR_LAYERS.indexOf(a.layer) - TOUR_LAYERS.indexOf(b.layer))
  return { summary: text(raw.summary, TOUR_SUMMARY_MAX), stops }
}

/** Which of the files read no stop shows, or shows only in part. */
export function coverageOf(hunks: readonly TourHunk[], stops: readonly Pick<TourStop, 'hunkIds'>[]): TourCoverage {
  const shown = new Set(stops.flatMap((s) => s.hunkIds))
  const files = new Map<string, { shown: number; total: number }>()
  for (const h of hunks) {
    const f = files.get(h.path) ?? { shown: 0, total: 0 }
    f.total++
    if (shown.has(h.id)) f.shown++
    files.set(h.path, f)
  }
  const uncovered: string[] = []
  const partly: TourCoverage['partly'] = []
  for (const [path, f] of files) {
    if (f.shown === 0) uncovered.push(path)
    else if (f.shown < f.total) partly.push({ path, ...f })
  }
  return { uncovered, partly }
}
