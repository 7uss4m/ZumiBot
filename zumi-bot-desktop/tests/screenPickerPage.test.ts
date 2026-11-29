import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const page = (name: string): string => readFileSync(join(__dirname, '../src/pages', name), 'utf8')

describe('screen picker page', () => {
  it('runs only its own script and loads images from data URLs only', () => {
    const html = page('screen-picker.html')
    const csp = html.match(/Content-Security-Policy"\s+content="([^"]*)"/)?.[1] ?? ''
    expect(csp).toContain("script-src 'self'")
    expect(csp).toContain('img-src data:')
    expect(csp).not.toContain('unsafe')
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/)
  })

  it('puts a window title in as text, never as markup', () => {
    const js = page('screen-picker.js')
    expect(js).toContain('name.textContent = source.name')
    expect(js).not.toMatch(/innerHTML|insertAdjacentHTML|outerHTML/)
  })
})
