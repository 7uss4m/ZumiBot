import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { buildShareDoc, reactRuntimeReader } from '../../../src/core/miniapps/miniAppShareDoc'

const theme = { tokens: { '--bg': '#fff' }, dark: false }
const o = { reactRuntime: async () => '/*react-stub*/', nonce: 'nonce123' }

describe('buildShareDoc', () => {
  it('builds an html app with its code and nonce', async () => {
    const r = await buildShareDoc({ format: 'html', code: '<p id="x">hi</p>' }, theme, o)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.html).toContain('<p id="x">hi</p>')
      expect(r.html).toContain('nonce123')
    }
  })

  it('compiles a jsx app', async () => {
    const r = await buildShareDoc({ format: 'jsx', code: 'export default () => <div>Hello</div>' }, theme, o)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.html).toContain('react-stub')
      expect(r.html).toContain('jsx')
      expect(r.html).not.toContain('<div>Hello</div>')
    }
  })

  it('compiles a tsx app', async () => {
    const r = await buildShareDoc({ format: 'tsx', code: 'const n: number = 1\nexport default () => <b>{n}</b>' }, theme, o)
    expect(r.ok).toBe(true)
  })

  it('refuses broken jsx with an error', async () => {
    const r = await buildShareDoc({ format: 'jsx', code: 'export default () => <div' }, theme, o)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.length).toBeGreaterThan(0)
  })

  it('does not load the runtime for html', async () => {
    const reactRuntime = vi.fn(async () => 'x')
    await buildShareDoc({ format: 'html', code: '<p/>' }, theme, { reactRuntime, nonce: 'n' })
    expect(reactRuntime).not.toHaveBeenCalled()
  })

  it('sanitizes theme token values', async () => {
    const r = await buildShareDoc(
      { format: 'html', code: '<p/>' },
      { tokens: { '--bg': '</style><script>alert(1)</script>' }, dark: false },
      o
    )
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.html).not.toContain('<script>alert(1)')
  })

  it('reports a runtime read failure as an error', async () => {
    const r = await buildShareDoc({ format: 'jsx', code: 'export default () => <i/>' }, theme, {
      reactRuntime: async () => {
        throw new Error('ENOENT: /home/me/secret/dist/web/miniapp-react.js')
      },
      nonce: 'n'
    })
    expect(r).toEqual({ ok: false, error: 'Mini-App React runtime is missing from this build' })
  })
})

describe('reactRuntimeReader', () => {
  it('reads miniapp-react.js once and caches it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zb-web-'))
    writeFileSync(join(dir, 'miniapp-react.js'), 'RUNTIME')
    const read = reactRuntimeReader(dir)
    expect(await read()).toBe('RUNTIME')
    writeFileSync(join(dir, 'miniapp-react.js'), 'CHANGED')
    expect(await read()).toBe('RUNTIME')
  })
})
