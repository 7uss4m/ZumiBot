import { isDark } from '../theme'

const DARK_QUERY = '(prefers-color-scheme: dark)'

const PROBED_COLOR_TOKENS = [
  '--bg',
  '--bg-sidebar',
  '--bg-raised',
  '--bg-hover',
  '--bg-selected',
  '--fg',
  '--fg-muted',
  '--border',
  '--accent',
  '--accent-hover',
  '--accent-fg',
  '--accent-text',
  '--accent-soft',
  '--sel-bg',
  '--sel-border',
  '--sel-fg',
  '--tile-bg',
  '--ring',
  '--code-bg',
  '--link',
  '--error',
  '--error-bg',
  '--success',
  '--success-fg',
  '--warning'
] as const

const PROBED_RAW_TOKENS = ['--font-sans', '--font-mono', '--radius-pane', '--radius-card', '--radius-control'] as const

export function subscribeMiniAppTheme(onChange: () => void): () => void {
  const media = window.matchMedia(DARK_QUERY)
  const attr = new MutationObserver(onChange)
  attr.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-accent'] })
  media.addEventListener('change', onChange)
  return () => {
    attr.disconnect()
    media.removeEventListener('change', onChange)
  }
}

export const miniAppDarkNow = (): boolean => isDark(document.documentElement, window.matchMedia(DARK_QUERY).matches)

export const miniAppLookNow = (): string => `${miniAppDarkNow() ? 'dark' : 'light'}:${document.documentElement.dataset.accent ?? 'blue'}`

/** Probes ZumiBot's resolved CSS custom properties so sandboxed Mini-Apps inherit the live theme without same-origin access. */
export function probeMiniAppTheme(): { dark: boolean; tokens: Record<string, string> } {
  const dark = miniAppDarkNow()
  const tokens: Record<string, string> = {}
  if (typeof document === 'undefined' || !document.body) return { dark, tokens }

  const probe = document.createElement('span')
  probe.hidden = true
  document.body.append(probe)
  for (const name of PROBED_COLOR_TOKENS) {
    probe.style.color = `var(${name})`
    const computed = getComputedStyle(probe).color.trim()
    if (computed) tokens[name] = computed
  }
  probe.remove()

  const rootStyle = getComputedStyle(document.documentElement)
  for (const name of PROBED_RAW_TOKENS) {
    const val = rootStyle.getPropertyValue(name).trim()
    if (val) tokens[name] = val
  }
  if (!tokens['--font-sans']) {
    const bodyFont = getComputedStyle(document.body).fontFamily.trim()
    if (bodyFont) tokens['--font-sans'] = bodyFont
  }
  return { dark, tokens }
}

export function makeMiniAppNonce(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}
