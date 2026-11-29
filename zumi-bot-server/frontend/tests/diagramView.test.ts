import { describe, expect, it } from 'vitest'
import {
  MAX_SCALE,
  MIN_SCALE,
  diagramFileName,
  fitView,
  pngSize,
  standaloneSvg,
  svgSize,
  wheelFactor,
  zoomAt
} from '../src/state/diagramView'

describe('zoomAt', () => {
  it('keeps the point under the cursor fixed', () => {
    const v = zoomAt({ scale: 1, x: 10, y: -5 }, 2, 40, 20)
    // the content point under (40,20) before: (40-10)/1; after: (40-x)/2
    expect((40 - v.x) / v.scale).toBeCloseTo(30)
    expect((20 - v.y) / v.scale).toBeCloseTo(25)
  })
  it('clamps the scale', () => {
    expect(zoomAt({ scale: 1, x: 0, y: 0 }, 100, 0, 0).scale).toBe(MAX_SCALE)
    expect(zoomAt({ scale: 1, x: 0, y: 0 }, 0, 0, 0).scale).toBe(MIN_SCALE)
  })
})

describe('fitView', () => {
  it('shrinks a big diagram to fit', () => {
    expect(fitView({ width: 1000, height: 500 }, { width: 564, height: 800 }).scale).toBeCloseTo(0.5)
  })
  it('does not magnify a small one', () => {
    expect(fitView({ width: 100, height: 100 }, { width: 800, height: 600 }).scale).toBe(1)
  })
  it('survives an empty size', () => {
    expect(fitView({ width: 0, height: 0 }, { width: 800, height: 600 })).toEqual({ scale: 1, x: 0, y: 0 })
  })
})

describe('wheelFactor', () => {
  it('zooms in on scroll up, out on scroll down', () => {
    expect(wheelFactor(-100)).toBeGreaterThan(1)
    expect(wheelFactor(100)).toBeLessThan(1)
    expect(wheelFactor(0)).toBe(1)
  })
  it('caps a huge delta', () => {
    expect(wheelFactor(5000)).toBe(wheelFactor(100))
  })
})

const mermaidSvg =
  '<svg id="mermaid-1" width="100%" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120.5 80" style="max-width: 120.5px;" role="graphics-document"><g/></svg>'

describe('svgSize', () => {
  it('reads the viewBox', () => {
    expect(svgSize(mermaidSvg)).toEqual({ width: 120.5, height: 80 })
  })
  it('falls back to width and height', () => {
    expect(svgSize('<svg width="30" height="20px"></svg>')).toEqual({ width: 30, height: 20 })
  })
  it('is null without a size', () => {
    expect(svgSize('<svg></svg>')).toBeNull()
    expect(svgSize('nope')).toBeNull()
  })
})

describe('standaloneSvg', () => {
  it('gives the real size and drops the stretching style', () => {
    const out = standaloneSvg(mermaidSvg, { width: 120.5, height: 80 })
    expect(out).toContain('width="120.5" height="80"')
    expect(out).not.toContain('100%')
    expect(out).not.toContain('max-width')
    expect(out).toContain('viewBox="0 0 120.5 80"')
    expect(out).toContain('<g/></svg>')
  })
  it('adds the namespace when missing', () => {
    expect(standaloneSvg('<svg viewBox="0 0 1 1"></svg>', { width: 1, height: 1 })).toContain('xmlns="http://www.w3.org/2000/svg"')
  })
})

describe('pngSize', () => {
  it('doubles a normal diagram', () => {
    expect(pngSize({ width: 300, height: 100 })).toEqual({ width: 600, height: 200 })
  })
  it('shrinks a huge one to the canvas limit', () => {
    const s = pngSize({ width: 8000, height: 1000 })
    expect(s.width).toBe(4096)
    expect(s.height).toBe(512)
  })
})

describe('diagramFileName', () => {
  it('uses the first line', () => {
    expect(diagramFileName('flowchart TD\n A-->B', 'svg')).toBe('flowchart-td.svg')
  })
  it('prefers a title', () => {
    expect(diagramFileName('---\ntitle: Login Flow\n---\nflowchart TD', 'png')).toBe('login-flow.png')
  })
  it('falls back to diagram', () => {
    expect(diagramFileName('', 'png')).toBe('diagram.png')
    expect(diagramFileName('!!!', 'svg')).toBe('diagram.svg')
  })
})
