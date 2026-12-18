import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SITE_INPUTS, releaseFingerprint } from '../src/buildCheck.ts'
import type { LatestRelease } from '../src/latestRelease.ts'

const site = join(dirname(fileURLToPath(import.meta.url)), '..')
const rel = (version: string, assets: [string, string][]): LatestRelease => ({
  info: { version, publishedAt: '2026-01-01T00:00:00Z', notes: '' },
  assets: assets.map(([name, url]) => ({ name, url }))
})

describe('releaseFingerprint', () => {
  const base = rel('1.0.0', [
    ['a.tar.gz', 'u/1'],
    ['SHA256SUMS', 'u/2']
  ])

  it('ignores asset order and is a sha256 hex', () => {
    const swapped = rel('1.0.0', [
      ['SHA256SUMS', 'u/2'],
      ['a.tar.gz', 'u/1']
    ])
    expect(releaseFingerprint(swapped)).toBe(releaseFingerprint(base))
    expect(releaseFingerprint(base)).toMatch(/^[0-9a-f]{64}$/)
  })

  it('changes with the version, an attached asset or a re-uploaded one', () => {
    const fp = releaseFingerprint(base)
    expect(
      releaseFingerprint(
        rel('1.0.1', [
          ['a.tar.gz', 'u/1'],
          ['SHA256SUMS', 'u/2']
        ])
      )
    ).not.toBe(fp)
    expect(
      releaseFingerprint(
        rel('1.0.0', [
          ['a.tar.gz', 'u/1'],
          ['SHA256SUMS', 'u/2'],
          ['x.exe', 'u/3']
        ])
      )
    ).not.toBe(fp)
    expect(
      releaseFingerprint(
        rel('1.0.0', [
          ['a.tar.gz', 'u/9'],
          ['SHA256SUMS', 'u/2']
        ])
      )
    ).not.toBe(fp)
  })

  it('changes when the desktop signature arrives after the installers', () => {
    const before = rel('1.0.0', [['SHA256SUMS-desktop', 'u/5']])
    const after = rel('1.0.0', [
      ['SHA256SUMS-desktop', 'u/5'],
      ['SHA256SUMS-desktop.sig', 'u/6']
    ])
    expect(releaseFingerprint(after)).not.toBe(releaseFingerprint(before))
  })

  it('has a fixed value for no release', () => {
    expect(releaseFingerprint(null)).toBe(releaseFingerprint(null))
    expect(releaseFingerprint(null)).not.toBe(releaseFingerprint(base))
  })
})

describe('SITE_INPUTS', () => {
  it('names paths that exist', () => {
    for (const p of SITE_INPUTS) expect(existsSync(join(site, p)), p).toBe(true)
  })
})

// Static imports of a file, never `import type` (the build erases those). An `import { type X }` still counts: the safe side.
const IMPORT_RE = /^\s*(?:import|export)\s+(type\s+)?(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]/gm

function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith('@zumibot/shared/')
    ? join(site, '..', 'zumi-bot-server', 'shared', 'src', spec.slice('@zumibot/shared/'.length))
    : spec.startsWith('.')
      ? resolve(dirname(from), spec)
      : null
  if (!base) return null
  const hit = [base, `${base}.ts`, `${base}.tsx`].find((c) => /\.tsx?$/.test(c) && existsSync(c))
  if (!hit) throw new Error(`cannot resolve ${spec} from ${from}`)
  return hit
}

function closure(roots: string[]): Set<string> {
  const seen = new Set<string>()
  const visit = (file: string) => {
    if (seen.has(file)) return
    seen.add(file)
    for (const m of readFileSync(file, 'utf8').matchAll(IMPORT_RE)) {
      if (m[1]) continue
      const next = resolveImport(file, m[2])
      if (next) visit(next)
    }
  }
  roots.forEach(visit)
  return seen
}

describe('SITE_INPUTS and the gallery', () => {
  it('lists the gallery folder', () => {
    expect(SITE_INPUTS).toContain('../zumi-bot-gallery')
  })

  // A pack-format change in the app must redeploy the site (its build zips and checks every pack with that code), and an
  // ordinary app commit must not: so the outside files listed are exactly the ones the build imports, no fewer (a missed
  // change would not redeploy) and no more (a stale entry would redeploy for nothing).
  it('lists exactly the files outside the site that the gallery build imports', () => {
    const roots = ['galleryPack', 'galleryAgent', 'gallery', 'galleryPlugin', 'packPageHtml'].map((n) => join(site, 'src', `${n}.ts`))
    roots.push(join(site, 'vite.config.ts'))
    const outside = [...closure(roots)].filter((f) => !f.startsWith(site + sep)).sort()
    expect(outside.length).toBeGreaterThan(0)
    const server = resolve(site, '..', 'zumi-bot-server') + sep
    const listed = SITE_INPUTS.map((p) => resolve(site, p))
      .filter((f) => f.startsWith(server + 'shared') || f.startsWith(server + 'backend'))
      .sort()
    expect(listed).toEqual(outside)
  })

  it('does not list all of shared/ (an app-only commit must not redeploy)', () => {
    const shared = resolve(site, '..', 'zumi-bot-server', 'shared')
    expect(SITE_INPUTS.map((p) => resolve(site, p))).not.toContain(shared)
    expect(SITE_INPUTS.map((p) => resolve(site, p))).not.toContain(join(shared, 'src'))
  })
})
