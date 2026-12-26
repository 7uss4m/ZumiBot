import { createHash } from 'node:crypto'
import {
  TOUR_FILE_MAX,
  TOUR_INPUT_MAX,
  generatedText,
  readingRank,
  skipReason,
  splitHunk,
  type TourHunk,
  type TourLeftOut,
  type TourSkip
} from '@zumibot/shared/diffTour'
import { diffLines } from '@zumibot/shared/lineDiff'
import type { ChatItem, GitSide } from '@zumibot/shared/types'
import { maskSecretShapes } from '../audit/auditRedact'
import { scrubOutbound } from '../channels/channelScrub'
import { ackMessage } from '../chat/acknowledge'
import type { SnapshotFile } from '../git/changes'

/** Chat text one call may read, newest first, and the most of one message. */
export const TOUR_CHAT_MAX = 20_000
export const TOUR_MESSAGE_MAX = 4_000

export interface Secrets {
  values: string[]
  cards: string[]
}

// A closing tag in the text must not end its section early.
const defang = (text: string): string => text.replaceAll('</', '<\\/')
// Masked before anything is cut: a cut inside a secret would leave a part no mask knows.
export const clean = (text: string, secrets: Secrets): string => defang(maskSecretShapes(scrubOutbound(text, secrets)))
/** A path as the prompt names it: on one line, masked, with nothing that could end a tag. */
export const promptPath = (path: string, secrets: Secrets): string =>
  scrubOutbound(path, secrets)
    .replace(/\s+/g, ' ')
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')

/**
 * Ids from what a hunk says, not where it sits: an edit elsewhere in the file leaves them as they were. Hunks of one file
 * that read the same are numbered.
 */
export function hunkIds(hunks: readonly Omit<TourHunk, 'id'>[]): TourHunk[] {
  const seen = new Map<string, number>()
  return hunks.map((h) => {
    const id = createHash('sha256')
      .update(JSON.stringify([h.from ?? '', h.path, h.hunk.lines]))
      .digest('hex')
      .slice(0, 10)
    const n = (seen.get(id) ?? 0) + 1
    seen.set(id, n)
    return { id: n === 1 ? id : `${id}-${n}`, ...h }
  })
}

const textOf = (s: GitSide): string => ('text' in s ? s.text : '')

/** A private key block, or a vault value over several lines, which the +/- signs would hide from the line-by-line mask. */
const holdsSecret = (text: string, secrets: Secrets): boolean =>
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text) || secrets.values.some((v) => v.trim().includes('\n') && text.includes(v))

/** A file's hunks, or why it has none for the model. */
function hunksOf(f: SnapshotFile, secrets: Secrets): TourHunk[] | TourSkip {
  const named = skipReason(f.path, f.from)
  if (named !== null) return named
  if (f.before === null || f.after === null) return 'unreadable'
  for (const s of [f.before, f.after]) if ('miss' in s && s.miss !== 'absent') return s.miss
  const before = textOf(f.before)
  const after = textOf(f.after)
  if (holdsSecret(before, secrets) || holdsSecret(after, secrets)) return 'secret'
  if (generatedText(after === '' ? before : after)) return 'generated'
  const hunks = diffLines(before, after).flatMap((h) => splitHunk(h))
  if (hunks.length === 0) return 'no-text-change'
  return hunkIds(hunks.map((hunk) => ({ path: f.path, ...(f.from !== undefined ? { from: f.from } : {}), kind: f.kind, hunk })))
}

function fileText(f: SnapshotFile, hunks: readonly TourHunk[], secrets: Secrets): string {
  const from = f.from === undefined ? '' : ` from="${promptPath(f.from, secrets)}"`
  return [
    `<file path="${promptPath(f.path, secrets)}"${from} kind="${f.kind}">`,
    ...hunks.map((h) => `<hunk id="${h.id}">\n${clean(h.hunk.lines.join('\n'), secrets)}\n</hunk>`),
    '</file>'
  ].join('\n')
}

/**
 * What the model reads of the change: whole files up to the cap, source before tests before docs, secrets masked. Every
 * other file is listed with its reason. The hunks keep the real lines: the app draws those, never the model's copy.
 */
export function diffInput(
  files: readonly SnapshotFile[],
  secrets: Secrets,
  max = TOUR_INPUT_MAX
): { text: string; hunks: TourHunk[]; leftOut: TourLeftOut[] } {
  const leftOut: TourLeftOut[] = []
  const hunks: TourHunk[] = []
  const parts: string[] = []
  let used = 0
  const order = files.map((f, i) => ({ f, i })).sort((a, b) => readingRank(a.f.path) - readingRank(b.f.path) || a.i - b.i)
  for (const { f } of order) {
    const got = hunksOf(f, secrets)
    if (typeof got === 'string') {
      leftOut.push({ path: f.path, reason: got })
      continue
    }
    const text = fileText(f, got, secrets)
    if (text.length > TOUR_FILE_MAX) leftOut.push({ path: f.path, reason: 'too-big' })
    else if (used + text.length + 1 > max) leftOut.push({ path: f.path, reason: 'over-cap' })
    else {
      used += text.length + 1
      parts.push(text)
      hunks.push(...got)
    }
  }
  leftOut.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  return { text: parts.join('\n'), hunks, leftOut }
}

/** The user's messages and the agent's last reply, each under an id a stop's reason must name. The newest are kept. */
export function chatInput(items: readonly ChatItem[], secrets: Secrets): { text: string; messages: string[]; cut: boolean } {
  let cut = false
  const clip = (text: string): string => {
    const chars = [...text]
    if (chars.length <= TOUR_MESSAGE_MAX) return text
    cut = true
    return `${chars.slice(0, TOUR_MESSAGE_MAX).join('')}…`
  }
  const newest = [...items].reverse()
  const reply = newest.find((i) => i.type === 'assistant' && i.text.trim() !== '')
  const last = reply?.type === 'assistant' ? clip(clean(reply.text.trim(), secrets)) : ''
  let left = TOUR_CHAT_MAX - last.length
  const users: string[] = []
  for (const i of newest) {
    if (i.type !== 'user') continue
    const text = clip(clean(ackMessage(i).trim(), secrets))
    if (text === '') continue
    if (text.length > left) {
      cut = true
      break
    }
    left -= text.length
    users.unshift(text)
  }
  const messages = [...users.map((_, i) => `u${i + 1}`), ...(last === '' ? [] : ['r1'])]
  const text = [...users.map((t, i) => `<user id="u${i + 1}">${t}</user>`), ...(last === '' ? [] : [`<reply id="r1">${last}</reply>`])]
  return { text: text.join('\n'), messages, cut }
}
