// Build and CI side only (Node): turns an unzipped pack folder into a validated zip and its review model. This is the one site
// file that imports pack code, so a change in the pack format touches only this file.
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { assemblePack, parseManifest } from '@zumibot/shared/agentPack'
import { reviewOf } from '@zumibot/shared/agentPackReview'
import { PackError, readZip, writeZip } from '../../zumi-bot-server/backend/src/core/packs/zipFormat.ts'
import { parseGalleryMeta, validSlug, type GalleryCard, type GalleryPage } from './gallery.ts'
import { agentLook } from './galleryAgent.ts'

export class GalleryError extends Error {
  // Explicit field, not a parameter property: node's type stripping does not run those.
  readonly slug: string
  constructor(slug: string, reason: string) {
    super(`${slug}: ${reason}`)
    this.name = 'GalleryError'
    this.slug = slug
  }
}

export interface LoadedPack extends GalleryPage {
  zip: Buffer
}

// Code-unit order, no locale: the zip, and so its hash, must not depend on the machine that builds it.
const byUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

// File names go into error text; a control character in one must not reach a terminal or a PR comment.
// eslint-disable-next-line no-control-regex
const shown = (name: string) => name.replace(/[\u0000-\u001f\u007f]/g, '?')

// What a diff may hide: NUL makes git show a file as binary, bidi controls reorder text, other C0 controls (bell, escape)
// move a terminal cursor. Tab, LF and CR are normal text. Applied to UTF-8 text only; binary files are left alone.
// eslint-disable-next-line no-control-regex
const HIDDEN_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/

const SECRETS: [kind: string, re: RegExp][] = [
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36,}/],
  ['GitHub token', /\bgithub_pat_[A-Za-z0-9_]{22,}/],
  // Before the generic sk- shape, which it would also match.
  ['Anthropic key', /\bsk-ant-[A-Za-z0-9_-]{16,}/],
  ['API key', /\bsk-[A-Za-z0-9_-]{20,}/],
  ['AWS key', /\bAKIA[0-9A-Z]{16}\b/],
  ['Slack token', /\bxox[abp]-[A-Za-z0-9-]{10,}/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}/],
  ['Stripe key', /\b[sr]k_live_[0-9A-Za-z]{24,}/],
  ['GitLab token', /\bglpat-[A-Za-z0-9_-]{20,}/],
  ['npm token', /\bnpm_[A-Za-z0-9]{36}/],
  ['Bearer token', /\bBearer\s+(?![{$])[A-Za-z0-9._~+/=-]{20,}/],
  // A `{{pack:...}}` or `${vault:...}` placeholder has braces or a dollar sign where the user or password would be.
  ['URL with credentials', /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@{}$]+:[^\s/@{}$]+@[^\s/]+/i],
  ['Slack webhook', /\bhooks\.slack\.com\/services\/[A-Za-z0-9]/],
  ['Discord webhook', /\bdiscord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/[A-Za-z0-9]/],
  ['Telegram bot token', /(?<![\w:])\d{8,10}:[A-Za-z0-9_-]{35}(?![A-Za-z0-9_-])/],
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['JWT', /\beyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/],
  // The lookbehind keeps src/home/page/ and ~/home/x/ out; a doubled backslash is how JSON holds one. The name may end the
  // path (`HOME=/home/alice`), so it ends at a separator, a quote, white space or the end of the text.
  ['home path', /(?<![\w.~-])\/(?:home|Users)\/[A-Za-z0-9._-]+(?=[/\\"'\s]|$)/],
  ['home path', /(?<![\w.~-])\/root(?=[/\\"'\s]|$)/],
  ['home path', /\b[A-Za-z]:\\{1,2}Users\\{1,2}[^\s\\/"'`]+(?=[/\\"'`\s]|$)/]
]

/** The kind of secret or personal path in a text file, or null. Never returns any part of the value. */
export function scanText(_file: string, text: string): string | null {
  for (const [kind, re] of SECRETS) if (re.test(text)) return kind
  return null
}

function walk(slug: string, base: string, rel: string, out: Map<string, Buffer>): void {
  const dir = rel ? join(base, ...rel.split('/')) : base
  const names = readdirSync(dir).sort(byUnit)
  if (names.length === 0) throw new GalleryError(slug, `${shown(rel || 'pack')} is an empty folder`)
  for (const n of names) {
    const entry = rel ? `${rel}/${n}` : n
    const st = lstatSync(join(dir, n))
    if (st.isSymbolicLink()) throw new GalleryError(slug, `${shown(entry)} is a symbolic link`)
    if (st.isDirectory()) walk(slug, base, entry, out)
    else if (st.isFile()) out.set(entry, readFileSync(join(dir, n)))
    else throw new GalleryError(slug, `${shown(entry)} is not a regular file`)
  }
}

function readMeta(slug: string, dir: string) {
  const file = join(dir, 'gallery.json')
  if (!existsSync(file)) throw new GalleryError(slug, 'gallery.json is missing')
  // Read outside the try: an fs error is not "bad JSON" and gets its own message from the caller.
  const text = readFileSync(file, 'utf8')
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new GalleryError(slug, 'gallery.json is not valid JSON')
  }
  const meta = parseGalleryMeta(raw)
  if ('error' in meta) throw new GalleryError(slug, meta.error)
  return meta
}

/** Loads `<root>/packs/<slug>/{gallery.json,pack/}` and refuses anything the importer or the gallery would not take. */
export function loadGalleryPack(dir: string): LoadedPack {
  const slug = basename(resolve(dir))
  try {
    return load(dir, slug)
  } catch (e) {
    if (e instanceof GalleryError) throw e
    // An fs error's message holds a path; only its code (or name) is shown.
    const code = (e as NodeJS.ErrnoException).code ?? (e instanceof Error ? e.name : 'unknown error')
    throw new GalleryError(slug, `could not be read (${code})`)
  }
}

function load(dir: string, slug: string): LoadedPack {
  const fail = (reason: string) => new GalleryError(slug, reason)
  if (!validSlug(slug)) throw fail('the folder name must be lowercase letters, numbers and single hyphens, at most 60 characters')
  if (!lstatSync(dir).isDirectory()) throw fail('is not a folder')
  const meta = readMeta(slug, dir)

  const packDir = join(dir, 'pack')
  if (!existsSync(packDir) || !lstatSync(packDir).isDirectory()) throw fail('pack/ is missing')
  const files = new Map<string, Buffer>()
  walk(slug, packDir, '', files)

  // The manifest is read first: it decides the exec bits, and the unlisted-file check below needs its list to name the file
  // (the importer's own sentence does not).
  const manifestBytes = files.get('manifest.json')
  if (!manifestBytes) throw fail('pack/manifest.json is missing')
  const manifest = parseManifest(manifestBytes.toString('utf8'))
  if ('error' in manifest) throw fail(manifest.error)
  const exec = new Set<string>()
  const listed = new Set<string>(['manifest.json'])
  for (const a of manifest.agents) listed.add(a.file)
  for (const w of manifest.workflows) listed.add(w.file)
  for (const r of manifest.routines) listed.add(r.file)
  for (const s of manifest.skills) {
    for (const f of s.files) listed.add(`${s.dir}/${f}`)
    for (const f of s.exec) exec.add(`${s.dir}/${f}`)
  }
  for (const name of files.keys()) if (!listed.has(name)) throw fail(`${shown(name)} is not listed in the manifest`)
  for (const name of listed) if (!files.has(name)) throw fail(`${shown(name)} is listed in the manifest but missing`)

  const zip = writeZip([...files].map(([name, data]) => ({ name, data, exec: exec.has(name) })))
  let pack
  try {
    pack = assemblePack(readZip(zip))
  } catch (e) {
    if (e instanceof PackError) throw fail(e.message)
    throw e
  }
  if ('error' in pack) throw fail(pack.error)

  const utf8 = new TextDecoder('utf-8', { fatal: true })
  for (const [name, data] of files) {
    let text: string
    try {
      text = utf8.decode(data)
      if (HIDDEN_CONTROL.test(text)) throw fail(`${shown(name)} contains a hidden control character`)
    } catch (e) {
      if (e instanceof GalleryError) throw e
      // Not UTF-8 (a Latin-1 script, an image): scan the bytes as Latin-1 so one odd byte cannot hide a token.
      text = data.toString('latin1')
    }
    const kind = scanText(name, text)
    if (kind) throw fail(`${shown(name)} contains what looks like a ${kind}`)
  }

  // An empty local: nothing clashes except the reserved names, which is what the gallery must refuse.
  const review = reviewOf(pack, { agentNames: [], reserved: [], skillNames: [], apiKeys: [], logins: [], chats: [] }, 'gallery')
  for (const a of review.agents) {
    if (a.clash) throw fail(`the agent ${a.packName} has a reserved name`)
    if (a.blocked) throw fail(`the agent ${a.packName} cannot be installed: ${a.blocked}`)
    if (a.dropped.length > 0) throw fail(`the agent ${a.packName} has ${a.dropped.join(' and ')} the app could not keep`)
  }
  for (const s of review.skills) if (s.blocked) throw fail(`the skill ${s.name} cannot be installed: ${s.blocked}`)
  for (const w of review.workflows) if (w.blocked) throw fail(`the workflow ${w.id} cannot be installed: ${w.blocked}`)
  for (const r of review.routines) if (r.blocked) throw fail(`the routine ${r.id} cannot be installed: ${r.blocked}`)

  const look = (name: string) => agentLook(name, (pack.agents.get(name) ?? '').replace(/^\uFEFF/, ''))
  const card: GalleryCard = {
    slug,
    name: manifest.name,
    description: manifest.description,
    main: look(manifest.main),
    others: manifest.agents.filter((a) => a.name !== manifest.main).map((a) => look(a.name)),
    counts: {
      agents: manifest.agents.length,
      skills: manifest.skills.length,
      workflows: manifest.workflows.length,
      routines: manifest.routines.length
    },
    author: meta.author,
    tags: meta.tags,
    added: meta.added,
    size: zip.length,
    sha256: createHash('sha256').update(zip).digest('hex')
  }
  return { card, review, zip }
}

/** Every pack under `<root>/packs`, sorted by slug; no `packs/` folder means no packs. */
export function loadGallery(root: string): LoadedPack[] {
  const packs = join(root, 'packs')
  if (!existsSync(packs)) return []
  return readdirSync(packs)
    .sort(byUnit)
    .map((name) => {
      if (!lstatSync(join(packs, name)).isDirectory()) throw new GalleryError(name, 'is not a pack folder')
      return loadGalleryPack(join(packs, name))
    })
}
