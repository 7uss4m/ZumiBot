// Draws ZumiBot Wrapped's share card (docs/architecture/wrapped.md) on a canvas: a 1080×1350 PNG made in the browser,
// so nothing about the user's year leaves the machine until they post it. Words come from state/wrapped.ts#shareCard.
import type { ShareCard } from '../state/wrapped'

export const CARD_W = 1080
export const CARD_H = 1350
const FONT = '"Inter", "Segoe UI", system-ui, -apple-system, sans-serif'

/** Shrinks a line's font until it fits the width; the text itself is never cut. */
function fitText(ctx: CanvasRenderingContext2D, text: string, weight: number, size: number, maxW: number): number {
  let s = size
  ctx.font = `${weight} ${s}px ${FONT}`
  while (s > 18 && ctx.measureText(text).width > maxW) {
    s -= 2
    ctx.font = `${weight} ${s}px ${FONT}`
  }
  return s
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

export function drawShareCard(canvas: HTMLCanvasElement, card: ShareCard): void {
  canvas.width = CARD_W
  canvas.height = CARD_H
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const bg = ctx.createLinearGradient(0, 0, CARD_W, CARD_H)
  bg.addColorStop(0, '#1b1446')
  bg.addColorStop(0.55, '#3a1d7a')
  bg.addColorStop(1, '#0f5f73')
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, CARD_W, CARD_H)
  // Two soft glows give the card depth without an image.
  for (const [x, y, r, c] of [
    [900, 180, 420, 'rgba(255, 104, 186, 0.35)'],
    [140, 1180, 480, 'rgba(76, 214, 196, 0.30)']
  ] as const) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r)
    g.addColorStop(0, c)
    g.addColorStop(1, 'rgba(0, 0, 0, 0)')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, CARD_W, CARD_H)
  }

  const pad = 88
  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = 'rgba(255, 255, 255, 0.72)'
  ctx.font = `600 34px ${FONT}`
  ctx.fillText('ZUMIBOT WRAPPED', pad, 150)
  ctx.fillStyle = '#ffffff'
  const hs = fitText(ctx, card.headline, 800, 84, CARD_W - pad * 2)
  ctx.fillText(card.headline, pad, 150 + hs + 36)

  // Stats: a 2×2 grid of tiles.
  const top = 360
  const gap = 32
  const tw = (CARD_W - pad * 2 - gap) / 2
  const th = 230
  card.stats.slice(0, 4).forEach((s, i) => {
    const x = pad + (i % 2) * (tw + gap)
    const y = top + Math.floor(i / 2) * (th + gap)
    roundRect(ctx, x, y, tw, th, 36)
    ctx.fillStyle = 'rgba(255, 255, 255, 0.10)'
    ctx.fill()
    ctx.fillStyle = '#ffffff'
    fitText(ctx, s.value, 800, 92, tw - 64)
    ctx.fillText(s.value, x + 36, y + 128)
    ctx.fillStyle = 'rgba(255, 255, 255, 0.75)'
    fitText(ctx, s.label, 500, 34, tw - 64)
    ctx.fillText(s.label, x + 36, y + 188)
  })

  if (card.topAgent) {
    const y = top + 2 * (th + gap) + 20
    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)'
    ctx.font = `600 32px ${FONT}`
    ctx.fillText('MY TOP AGENT', pad, y + 40)
    ctx.fillStyle = '#ffffff'
    const ns = fitText(ctx, card.topAgent.label, 800, 76, CARD_W - pad * 2)
    ctx.fillText(card.topAgent.label, pad, y + 50 + ns)
    ctx.fillStyle = '#ffd36e'
    fitText(ctx, card.topAgent.title, 700, 44, CARD_W - pad * 2)
    ctx.fillText(card.topAgent.title, pad, y + 50 + ns + 62)
  }

  ctx.fillStyle = 'rgba(255, 255, 255, 0.65)'
  ctx.font = `500 30px ${FONT}`
  ctx.fillText(card.footer, pad, CARD_H - 80)
}

export function cardBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not make the image'))), 'image/png')
  )
}

/** Copies the card as an image; throws where the browser cannot put images on the clipboard. */
export async function copyCard(canvas: HTMLCanvasElement): Promise<void> {
  if (typeof ClipboardItem === 'undefined' || typeof navigator.clipboard?.write !== 'function')
    throw new Error('This browser cannot copy images. Download it instead.')
  // The pending blob keeps the click's permission in Safari while the PNG is encoded.
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': cardBlob(canvas) })])
}
