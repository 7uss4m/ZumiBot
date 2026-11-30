import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// The shell's pages load from disk and keep their own copy of the app's tokens; this keeps the copy from drifting.
const app = readFileSync(join(__dirname, '../../zumi-bot-server/frontend/src/styles/tokens.css'), 'utf8')
const pages = readFileSync(join(__dirname, '../src/pages/tokens.css'), 'utf8')
const pagesDir = join(__dirname, '../src/pages')

/** `--name: value;` pairs from a file's first `:root {…}` block, with whitespace and comments squeezed out. */
function rootTokens(css: string): Map<string, string> {
  const start = css.indexOf(':root {')
  const block = css.slice(start, css.indexOf('\n}', start)).replace(/\/\*[\s\S]*?\*\//g, '')
  const out = new Map<string, string>()
  for (const m of block.matchAll(/(--[\w-]+):\s*([^;]+);/g)) out.set(m[1], m[2].replace(/\s+/g, ' ').trim())
  return out
}

describe('desktop page tokens', () => {
  const ours = rootTokens(pages)
  const theirs = rootTokens(app)

  it('copies a useful set of the app tokens', () => {
    for (const t of ['--bg', '--bg-sidebar', '--fg', '--fg-muted', '--accent', '--ring', '--error', '--font-sans', '--shadow-pane'])
      expect(ours.has(t)).toBe(true)
  })

  it('keeps every copied token equal to the app', () => {
    for (const [name, value] of ours) expect({ name, value }).toEqual({ name, value: theirs.get(name) })
  })

  it('loads the shared tokens before each page sheet, and no page sets its own font stack', () => {
    for (const page of ['picker.html', 'error.html', 'sync.html', 'rail.html', 'screen-picker.html']) {
      const html = readFileSync(join(pagesDir, page), 'utf8')
      const links = [...html.matchAll(/<link[^>]*href="\.\/([\w-]+\.css)"/g)].map((m) => m[1])
      expect(links[0]).toBe('tokens.css')
    }
    for (const sheet of ['picker.css', 'rail.css', 'screen-picker.css'])
      expect(readFileSync(join(pagesDir, sheet), 'utf8')).not.toMatch(/system-ui/)
  })
})
