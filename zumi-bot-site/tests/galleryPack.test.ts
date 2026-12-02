import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { assemblePack, PACK_TEXT } from '@zumibot/shared/agentPack'
import { readZip } from '../../zumi-bot-server/backend/src/core/packs/zipFormat.ts'
import { GalleryError, loadGallery, loadGalleryPack, scanText } from '../src/galleryPack.ts'

// A PNG header with bytes that are not valid UTF-8, so the scan must skip it instead of decoding it.
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe, 0x80, 0x01])

const agentFile = (name: string, extra = '', icon = 'cat') =>
  `---\nname: ${name}\ndescription: Helps out\nicon: ${icon}\ncolor: red\n${extra}---\nBe helpful.\n`

function manifest(over: Record<string, unknown> = {}) {
  return {
    format: 'zumibot-pack',
    version: 1,
    name: 'helper-pack',
    description: 'A tiny pack',
    createdWith: '0.2.0',
    createdAt: '2026-11-29T00:00:00.000Z',
    main: 'helper',
    agents: [{ name: 'helper', file: 'agents/helper.md' }],
    skills: [
      {
        name: 'my-skill',
        dir: 'skills/my-skill',
        files: ['SKILL.md', 'assets/logo.png', 'run.sh'],
        exec: ['run.sh']
      }
    ],
    workflows: [],
    routines: [],
    folders: [],
    keys: [],
    httpKeys: [],
    chats: [],
    emailAccounts: [],
    droppedFilters: [],
    ...over
  }
}

const SKILL_MD = '---\nname: my-skill\ndescription: Does a thing\n---\nSteps.\n'

function packFiles(over: Record<string, unknown> = {}): Record<string, Buffer | string> {
  return {
    'manifest.json': JSON.stringify(manifest(over), null, 2),
    'agents/helper.md': agentFile('helper'),
    'skills/my-skill/SKILL.md': SKILL_MD,
    'skills/my-skill/assets/logo.png': PNG,
    'skills/my-skill/run.sh': '#!/bin/sh\necho hi\n'
  }
}

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'gallery-pack-'))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const meta = { author: 'alice', tags: ['coding'], added: '2026-11-29' }

function put(slug: string, files: Record<string, Buffer | string>, galleryJson: unknown = meta): string {
  const dir = join(root, 'packs', slug)
  mkdirSync(join(dir, 'pack'), { recursive: true })
  if (galleryJson !== null)
    writeFileSync(join(dir, 'gallery.json'), typeof galleryJson === 'string' ? galleryJson : JSON.stringify(galleryJson))
  for (const [name, data] of Object.entries(files)) {
    const p = join(dir, 'pack', name)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, data)
  }
  return dir
}

function refusal(fn: () => unknown): GalleryError {
  try {
    fn()
  } catch (e) {
    expect(e).toBeInstanceOf(GalleryError)
    return e as GalleryError
  }
  throw new Error('expected a GalleryError')
}

// Unix mode of one entry, read from the central directory (readZip does not return it).
function modeOf(zip: Buffer, name: string): number {
  let pos = zip.readUInt32LE(zip.length - 22 + 16)
  for (;;) {
    if (zip.readUInt32LE(pos) !== 0x02014b50) throw new Error('entry not found')
    const nameLen = zip.readUInt16LE(pos + 28)
    const total = 46 + nameLen + zip.readUInt16LE(pos + 30) + zip.readUInt16LE(pos + 32)
    if (zip.subarray(pos + 46, pos + 46 + nameLen).toString('utf8') === name) return (zip.readUInt32LE(pos + 38) >>> 16) & 0o777
    pos += total
  }
}

describe('loadGalleryPack', () => {
  it('loads a valid pack', () => {
    const p = loadGalleryPack(put('helper-pack', packFiles()))
    expect(p.card.slug).toBe('helper-pack')
    expect(p.card.name).toBe('helper-pack')
    expect(p.card.description).toBe('A tiny pack')
    expect(p.card.counts).toEqual({ agents: 1, skills: 1, workflows: 0, routines: 0 })
    expect(p.card.main).toEqual({ name: 'helper', shape: 'cat', color: 'red' })
    expect(p.card.others).toEqual([])
    expect(p.card).toMatchObject({ author: 'alice', tags: ['coding'], added: '2026-11-29' })
    expect(p.card.size).toBe(p.zip.length)
    expect(p.card.sha256).toBe(createHash('sha256').update(p.zip).digest('hex'))
    expect(p.review.name).toBe('helper-pack')
  })

  it('puts the other agents after the main one in manifest order', () => {
    const files = packFiles({
      agents: [
        { name: 'helper', file: 'agents/helper.md' },
        { name: 'second', file: 'agents/second.md' },
        { name: 'third', file: 'agents/third.md' }
      ]
    })
    files['agents/second.md'] = agentFile('second', '', 'lightning')
    files['agents/third.md'] = agentFile('third')
    const p = loadGalleryPack(put('three', files))
    expect(p.card.counts.agents).toBe(3)
    expect(p.card.others.map((a) => a.name)).toEqual(['second', 'third'])
    expect(p.card.others[0]!.shape).toBe('lightning')
  })

  it('builds a zip the importer reads back to the folder bytes', () => {
    const files = packFiles()
    const p = loadGalleryPack(put('helper-pack', files))
    const entries = readZip(p.zip)
    expect(assemblePack(entries)).not.toHaveProperty('error')
    expect([...entries.keys()].sort()).toEqual(Object.keys(files).sort())
    for (const [name, data] of Object.entries(files)) expect(entries.get(name)!.equals(Buffer.from(data))).toBe(true)
  })

  it('binary skill file round-trips', () => {
    const p = loadGalleryPack(put('helper-pack', packFiles()))
    expect(readZip(p.zip).get('skills/my-skill/assets/logo.png')!.equals(PNG)).toBe(true)
  })

  it('marks only the manifest exec files executable', () => {
    const p = loadGalleryPack(put('helper-pack', packFiles()))
    expect(modeOf(p.zip, 'skills/my-skill/run.sh')).toBe(0o755)
    expect(modeOf(p.zip, 'skills/my-skill/SKILL.md')).toBe(0o644)
  })

  it('is deterministic', () => {
    const a = loadGalleryPack(put('helper-pack', packFiles()))
    const b = loadGalleryPack(put('helper-pack', packFiles()))
    expect(a.card.sha256).toBe(b.card.sha256)
  })
})

describe('refusals', () => {
  it('a folder name that is not a slug', () => {
    const e = refusal(() => loadGalleryPack(put('Bad_Name', packFiles())))
    expect(e.slug).toBe('Bad_Name')
    expect(e.message).toContain('folder name must be')
  })

  it('a missing gallery.json', () => {
    expect(refusal(() => loadGalleryPack(put('no-meta', packFiles(), null))).message).toBe('no-meta: gallery.json is missing')
  })

  it('a gallery.json that is not JSON', () => {
    expect(refusal(() => loadGalleryPack(put('bad-json', packFiles(), '{nope'))).message).toBe('bad-json: gallery.json is not valid JSON')
  })

  it('an unknown key in gallery.json', () => {
    const e = refusal(() => loadGalleryPack(put('extra-key', packFiles(), { ...meta, license: 'MIT' })))
    expect(e.slug).toBe('extra-key')
    expect(e.message).toContain('extra-key')
    expect(e.message).toContain('license')
  })

  it('a missing pack folder', () => {
    const dir = put('no-pack', {})
    rmSync(join(dir, 'pack'), { recursive: true })
    expect(refusal(() => loadGalleryPack(dir)).message).toBe('no-pack: pack/ is missing')
  })

  it('a file that is not in the manifest', () => {
    const files = packFiles()
    files['skills/my-skill/notes.txt'] = 'hello'
    const e = refusal(() => loadGalleryPack(put('unlisted', files)))
    expect(e.message).toContain('unlisted')
    expect(e.message).toContain('skills/my-skill/notes.txt')
  })

  it('stray OS file named', () => {
    const files = packFiles()
    files['.DS_Store'] = 'x'
    const e = refusal(() => loadGalleryPack(put('stray', files)))
    expect(e.message).toContain('stray')
    expect(e.message).toContain('.DS_Store')
  })

  it('a file the manifest lists but the folder lacks', () => {
    const files = packFiles()
    delete files['skills/my-skill/run.sh']
    const e = refusal(() => loadGalleryPack(put('missing', files)))
    expect(e.message).toContain('missing')
    expect(e.message).toContain('skills/my-skill/run.sh')
  })

  it('a manifest the importer refuses', () => {
    const files = packFiles()
    files['manifest.json'] = '{"format":"nope"}'
    expect(refusal(() => loadGalleryPack(put('bad-manifest', files))).message).toBe(`bad-manifest: ${PACK_TEXT.badManifest}`)
  })

  it('a symlink', () => {
    // The link takes a manifest-listed name and points at a valid agent file, so only the symlink check can refuse it.
    const dir = put('linked', packFiles())
    writeFileSync(join(dir, 'real-helper.md'), agentFile('helper'))
    rmSync(join(dir, 'pack', 'agents', 'helper.md'))
    symlinkSync(join(dir, 'real-helper.md'), join(dir, 'pack', 'agents', 'helper.md'))
    const e = refusal(() => loadGalleryPack(dir))
    expect(e.message).toBe('linked: agents/helper.md is a symbolic link')
  })

  it('an empty folder', () => {
    const dir = put('hollow', packFiles())
    mkdirSync(join(dir, 'pack', 'workflows'))
    expect(refusal(() => loadGalleryPack(dir)).message).toBe('hollow: workflows is an empty folder')
  })

  it('zumi-bot as an agent', () => {
    const files = packFiles({
      main: 'zumi-bot',
      agents: [{ name: 'zumi-bot', file: 'agents/zumi-bot.md' }]
    })
    delete files['agents/helper.md']
    files['agents/zumi-bot.md'] = agentFile('zumi-bot')
    expect(refusal(() => loadGalleryPack(put('zumi-pack', files))).message).toContain('has a reserved name')
  })

  it('an agent block the review would drop', () => {
    const files = packFiles()
    files['agents/helper.md'] = agentFile('helper', 'mcpServers:\n  foo:\n    command: x\n')
    const e = refusal(() => loadGalleryPack(put('droppy', files)))
    expect(e.message).toContain('droppy')
    expect(e.message).toContain('helper')
  })

  it('a secret in a text file names the file and the kind, never the value', () => {
    const token = 'ghp_' + 'a'.repeat(36)
    const files = packFiles()
    files['agents/helper.md'] = agentFile('helper').replace('Be helpful.', `Use ${token}`)
    const e = refusal(() => loadGalleryPack(put('leaky', files)))
    expect(e.message).toContain('leaky')
    expect(e.message).toContain('agents/helper.md')
    expect(e.message).not.toContain(token)
  })

  it.each([
    ['NUL', '\u0000'],
    ['bidi override', '\u202e'],
    ['bidi isolate', '\u2066'],
    ['bidi mark', '\u200f'],
    ['Arabic letter mark', '\u061c'],
    ['bell', '\x07'],
    ['escape', '\x1b']
  ])('refuses a %s hidden in a text file, naming the file and kind, never the value', (_label, ch) => {
    const files = packFiles()
    files['agents/helper.md'] = agentFile('helper').replace('Be helpful.', `Be ${ch}helpful.`)
    const e = refusal(() => loadGalleryPack(put('hidden', files)))
    expect(e.message).toBe('hidden: agents/helper.md contains a hidden control character')
    expect(e.message).not.toContain(ch)
  })

  it('refuses a hidden control character in a skill script too', () => {
    const files = packFiles()
    files['skills/my-skill/run.sh'] = '#!/bin/sh\necho hi\u0000\n'
    expect(refusal(() => loadGalleryPack(put('hidden2', files))).message).toContain(
      'skills/my-skill/run.sh contains a hidden control character'
    )
  })

  it('accepts tab, CR and LF, and leaves binary files alone', () => {
    const files = packFiles()
    files['agents/helper.md'] = agentFile('helper').replace('Be helpful.', 'Be\thelpful.\r\nOk.')
    // PNG holds NUL and other control bytes and is not UTF-8: it must not trip the text rule.
    expect(() => loadGalleryPack(put('plain', files))).not.toThrow()
  })

  it('a secret in a file that is not UTF-8 is still found', () => {
    const token = 'ghp_' + 'a'.repeat(36)
    const files = packFiles()
    // 0xe9 is a Latin-1 e-acute and breaks strict UTF-8 decoding.
    files['skills/my-skill/run.sh'] = Buffer.from(`#!/bin/sh\n# caf\u00e9 ${token}\n`, 'latin1')
    const e = refusal(() => loadGalleryPack(put('latin', files)))
    expect(e.message).toContain('skills/my-skill/run.sh')
    expect(e.message).toContain('GitHub token')
    expect(e.message).not.toContain(token)
  })

  it('an unexpected read error names the slug and only the error code', () => {
    const dir = put('odd', packFiles(), null)
    mkdirSync(join(dir, 'gallery.json'))
    const e = refusal(() => loadGalleryPack(dir))
    expect(e.message).toBe('odd: could not be read (EISDIR)')
  })
})

describe('scanText', () => {
  const hit = (s: string) => scanText('f.md', s)

  it.each([
    ['GitHub token', 'token ghp_' + 'A1b2'.repeat(9)],
    ['GitHub token', 'github_pat_' + 'a'.repeat(30)],
    ['Anthropic key', 'sk-ant-api03-' + 'a'.repeat(30)],
    ['API key', 'sk-' + 'a'.repeat(30)],
    ['AWS key', 'AKIA' + 'A'.repeat(16)],
    ['Slack token', 'xoxb-1234567890-abcdefghij'],
    ['Google API key', 'key=AIza' + 'a1B2-_'.repeat(5) + 'abcde'],
    ['Stripe key', 'sk_live_' + 'a1B2c3D4'.repeat(3)],
    ['Stripe key', 'rk_live_' + 'a1B2c3D4'.repeat(3)],
    ['GitLab token', 'glpat-' + 'a1B2-c3D4_'.repeat(2)],
    ['npm token', '//registry.npmjs.org/:_authToken=npm_' + 'a1B2c3'.repeat(6)],
    ['private key', '-----BEGIN OPENSSH PRIVATE KEY-----\nabc'],
    ['private key', '-----BEGIN PRIVATE KEY-----'],
    ['Bearer token', 'Authorization: Bearer ' + 'aB3-_.~+/='.repeat(3)],
    ['Bearer token', 'curl -H "Bearer ' + 'x'.repeat(24) + '"'],
    ['URL with credentials', 'postgres://admin:hunter2@db.example.com/app'],
    ['URL with credentials', 'https://alice:s3cret@example.com'],
    ['Slack webhook', 'https://hooks.slack.com/services/T000/B000/XXXXXXXX'],
    ['Discord webhook', 'https://discord.com/api/webhooks/123456789/abcDEF_-ghi'],
    ['Discord webhook', 'https://discordapp.com/api/webhooks/123456789/abcDEF_-ghi'],
    ['Telegram bot token', 'bot 123456789:' + 'AAF_-'.repeat(7)],
    ['JWT', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcDEF123_-xyz'],
    ['home path', 'cd /home/alice/work'],
    ['home path', 'open /Users/alice/Desktop'],
    ['home path', 'C:\\Users\\alice\\Documents'],
    ['home path', 'cd /home/alice'],
    ['home path', 'path=/Users/bob'],
    ['home path', 'HOME=/home/alice\n'],
    ['home path', '"/home/alice"'],
    ['home path', 'C:\\Users\\alice'],
    ['home path', '/root/.ssh/id'],
    ['home path', 'cd /root'],
    ['home path', '"C:\\\\Users\\\\alice\\\\Documents"']
  ])('finds a %s', (kind, text) => {
    const found = hit(text)
    expect(found).not.toBeNull()
    expect(found!.toLowerCase()).toContain(kind.toLowerCase())
    // Only the kind comes back, never any part of the matched value.
    expect(text.includes(found!)).toBe(false)
  })

  it.each([
    'cd ~/projects/app',
    'in {{pack:folder:f1}}',
    'Authorization: ${vault:GH_TOKEN}',
    'Authorization: Bearer ${vault:GH_TOKEN}',
    'Authorization: Bearer {{pack:token:t1}}',
    'Bearer shortvalue',
    'Bearer authentication is used',
    'https://{{pack:user}}:{{pack:pw}}@host.example',
    'https://user:${vault:PW}@host.example',
    'https://example.com/a:b@c',
    'https://user@example.com',
    'https://hooks.slack.com/services/{{pack:hook}}',
    'https://discord.com/api/webhooks/{id}/{token}',
    'ratio 12:30 and 12345678:short',
    'see src/home/page/index.ts',
    'a sk-short key',
    'plain prose'
  ])('passes %s', (text) => {
    expect(hit(text)).toBeNull()
  })
})

describe('loadGallery', () => {
  it('returns [] for a root with no packs folder', () => {
    expect(loadGallery(root)).toEqual([])
  })

  it('returns [] for an empty packs folder', () => {
    mkdirSync(join(root, 'packs'))
    expect(loadGallery(root)).toEqual([])
  })

  it('loads every pack sorted by slug', () => {
    put('zeta', packFiles())
    put('alpha', packFiles())
    expect(loadGallery(root).map((p) => p.card.slug)).toEqual(['alpha', 'zeta'])
  })

  it('fails the whole gallery on one bad pack', () => {
    put('alpha', packFiles())
    put('Bad_Name', packFiles())
    expect(refusal(() => loadGallery(root)).slug).toBe('Bad_Name')
  })

  it('refuses a loose file in packs/, so a stray .DS_Store cannot hide', () => {
    put('alpha', packFiles())
    writeFileSync(join(root, 'packs', '.DS_Store'), 'x')
    expect(refusal(() => loadGallery(root)).message).toContain('.DS_Store')
  })
})
