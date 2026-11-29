// Pure math for the fullscreen diagram viewer (DiagramViewer.tsx): zoom, pan, fit and the files a download makes.

export interface View {
  scale: number
  x: number
  y: number
}
export interface Size {
  width: number
  height: number
}

export const MIN_SCALE = 0.1
export const MAX_SCALE = 8
const SVG_NS = 'http://www.w3.org/2000/svg'
const PNG_SCALE = 2
// Browsers cap a canvas side (Safari at 4096 on phones), so a big diagram exports smaller than 2x instead of blank.
const PNG_MAX_SIDE = 4096

export const clampScale = (s: number): number => Math.min(MAX_SCALE, Math.max(MIN_SCALE, s))

/** Zoom to `scale` keeping the point under (px, py) — relative to the viewport's center — where it is. */
export function zoomAt(view: View, scale: number, px: number, py: number): View {
  const next = clampScale(scale)
  const k = next / view.scale
  return { scale: next, x: px - (px - view.x) * k, y: py - (py - view.y) * k }
}

/** The view that shows the whole diagram inside the viewport, centered, never magnified past 1:1. */
export function fitView(content: Size, viewport: Size, margin = 32): View {
  if (content.width <= 0 || content.height <= 0) return { scale: 1, x: 0, y: 0 }
  const w = Math.max(1, viewport.width - margin * 2)
  const h = Math.max(1, viewport.height - margin * 2)
  return { scale: clampScale(Math.min(1, w / content.width, h / content.height)), x: 0, y: 0 }
}

/** A wheel tick as a zoom factor: smooth for a trackpad's small deltas, capped for a mouse's big ones. */
export function wheelFactor(deltaY: number): number {
  return Math.exp(-Math.max(-100, Math.min(100, deltaY)) * 0.0015)
}

/** The drawn size of an SVG's text: its viewBox, else its width and height, else null. */
export function svgSize(svg: string): Size | null {
  const root = /<svg\b[^>]*>/i.exec(svg)?.[0]
  if (!root) return null
  const attr = (name: string): string | undefined => new RegExp(`\\s${name}="([^"]*)"`, 'i').exec(root)?.[1]
  const box = attr('viewBox')
    ?.trim()
    .split(/[\s,]+/)
    .map(Number)
  if (box?.length === 4 && box[2]! > 0 && box[3]! > 0 && box.every(Number.isFinite)) return { width: box[2]!, height: box[3]! }
  const width = parseFloat(attr('width') ?? '')
  const height = parseFloat(attr('height') ?? '')
  return width > 0 && height > 0 ? { width, height } : null
}

/**
 * The SVG as a file that opens on its own: Mermaid sizes it `width="100%"` with a max-width style, which a lone file
 * would stretch to the window, so it gets its real size and the namespace an image needs.
 */
export function standaloneSvg(svg: string, size: Size): string {
  const root = /<svg\b[^>]*>/i.exec(svg)?.[0]
  if (!root) return svg
  let tag = root.replace(/\s(?:width|height|style)="[^"]*"/gi, '')
  if (!/\sxmlns=/.test(tag)) tag = tag.replace(/<svg\b/i, `<svg xmlns="${SVG_NS}"`)
  tag = tag.replace(/<svg\b/i, `<svg width="${size.width}" height="${size.height}"`)
  return svg.replace(root, tag)
}

/** The PNG's pixel size: 2x for a sharp image, shrunk to fit one canvas. */
export function pngSize(size: Size): Size {
  const k = Math.min(PNG_SCALE, PNG_MAX_SIDE / Math.max(size.width, size.height))
  return { width: Math.max(1, Math.round(size.width * k)), height: Math.max(1, Math.round(size.height * k)) }
}

/** A file name from the diagram's source: its title or first line, kept to safe characters. */
export function diagramFileName(code: string, ext: 'svg' | 'png'): string {
  const title = /^\s*title\s*:?\s*(.+)$/im.exec(code)?.[1]
  const first = code.split('\n').find((l) => l.trim() !== '' && !l.trim().startsWith('%%') && l.trim() !== '---')
  const base = (title ?? first ?? 'diagram')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return `${base === '' ? 'diagram' : base}.${ext}`
}
