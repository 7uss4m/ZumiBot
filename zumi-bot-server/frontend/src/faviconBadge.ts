const FAVICON = '/favicon.png'
const SIZE = 64

let drawn: { key: string; url: string } | null = null

// The Routines tab dot's colour, resolved: canvas cannot read light-dark() or a custom property.
function warningColor(): string {
  const probe = document.createElement('span')
  probe.style.color = 'var(--warning)'
  probe.style.display = 'none'
  document.body.append(probe)
  const color = getComputedStyle(probe).color
  probe.remove()
  return color || '#ffb700'
}

function draw(color: string, label: string): Promise<string | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => {
      const canvas = document.createElement('canvas')
      canvas.width = SIZE
      canvas.height = SIZE
      const ctx = canvas.getContext('2d')
      if (!ctx) return resolve(null)
      ctx.drawImage(img, 0, 0, SIZE, SIZE)
      // Large enough to read at 16 px: the badge takes most of the icon's top-right.
      const h = SIZE * 0.56
      const w = label.length > 1 ? SIZE * 0.78 : h
      const x = SIZE - w
      ctx.beginPath()
      ctx.roundRect(x, 0, w, h, h / 2)
      ctx.fillStyle = color
      ctx.fill()
      // Dark text: white on amber is too faint at tab size.
      ctx.fillStyle = '#1a1a1a'
      ctx.font = `bold ${Math.round(h * 0.8)}px system-ui, sans-serif`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(label, x + w / 2, h / 2 + 1)
      resolve(canvas.toDataURL('image/png'))
    }
    img.onerror = () => resolve(null)
    img.src = FAVICON
  })
}

function iconLink(): HTMLLinkElement {
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
  if (!link) {
    link = document.createElement('link')
    link.rel = 'icon'
    link.type = 'image/png'
    document.head.append(link)
  }
  return link
}

let wanted: string | null = null

/** The normal icon, or the icon with an amber count badge while cards wait on the user (label from `iconBadge`). */
export async function setFaviconBadge(label: string | null): Promise<void> {
  wanted = label
  if (label === null) {
    iconLink().href = FAVICON
    return
  }
  const color = warningColor()
  const key = `${color}|${label}`
  if (drawn?.key !== key) {
    const url = await draw(color, label)
    if (url) drawn = { key, url }
  }
  // The count may have changed while the image loaded.
  if (wanted === label && drawn?.key === key) iconLink().href = drawn.url
}
