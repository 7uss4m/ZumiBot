import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (f: string) => readFileSync(join(__dirname, '../src/pages', f), 'utf8')
const html = read('rail.html')
const js = read('rail.js')

describe('rail page', () => {
  it('loads its own script and styles and has the icon column and the add button', () => {
    expect(html).toMatch(/<script[^>]*src="\.\/rail\.js"/)
    expect(html).toMatch(/<link[^>]*href="\.\/rail\.css"/)
    expect(html).toMatch(/id="icons"/)
    expect(html).toMatch(/<button[^>]*data-testid="rail-add"[^>]*>\s*\+\s*<\/button>/)
  })

  it('talks only to the rail bridge, never the app bridge or the network', () => {
    expect(js).toMatch(/window\.zumibotRail/)
    expect(js).not.toMatch(/zumibotDesktop|zumibotPages|fetch\(|XMLHttpRequest|innerHTML/)
  })

  it('marks the selected icon with aria-pressed and explains an older server', () => {
    expect(js).toMatch(/aria-pressed/)
    expect(js).toContain('Older server: update it to see its badges here.')
    expect(js).toMatch(/data-testid['"],\s*['"]rail-icon/)
  })
})
