import type { ComponentType } from 'react'
import { createRoot, hydrateRoot } from 'react-dom/client'
import { pageTree } from './pageTree.tsx'
import { STYLE_ATTR } from './prerenderHtml.ts'

/**
 * Starts a page in the browser. The build prerenders every page (scripts/prerender.mjs), so its root already holds the
 * markup and React hydrates it; the dev server serves the empty root, which gets a fresh render.
 */
export function mount(Page: ComponentType): void {
  const root = document.getElementById('root') as HTMLElement
  if (!root.hasChildNodes()) {
    createRoot(root).render(pageTree(Page))
    return
  }
  // Hydration never sets a style, so the prerendered ones go on first, through the CSSOM (see STYLE_ATTR).
  for (const el of root.querySelectorAll<HTMLElement | SVGElement>(`[${STYLE_ATTR}]`)) {
    el.style.cssText = el.getAttribute(STYLE_ATTR) ?? ''
    el.removeAttribute(STYLE_ATTR)
  }
  hydrateRoot(root, pageTree(Page))
}
