import { createContext, useContext, useEffect, useRef, useState, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { linkMenuUrl } from '../state/linkMenu'
import { useFitInViewport } from '../useFitInViewport'

/** Set where a chat is open: opens a link in that chat's agent browser. Absent (no single agent, the island): the menu leaves the item out. */
export const LinkMenuContext = createContext<{ openInAgentBrowser?: (url: string) => void } | null>(null)

/** Right click on a chat link: Open in agent browser, Open in browser (external), Copy link address. */
export function useLinkMenu(href: string | undefined): { onContextMenu: (e: MouseEvent) => void; menu: React.ReactNode } {
  const ctx = useContext(LinkMenuContext)
  const [at, setAt] = useState<{ x: number; y: number; url: string } | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  useFitInViewport(ref, at)
  useEffect(() => {
    if (!at) return
    const close = (): void => setAt(null)
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('mousedown', close)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, true)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('keydown', key)
    }
  }, [at])
  const onContextMenu = (e: MouseEvent): void => {
    const url = linkMenuUrl(href, window.location.origin)
    if (url === null) return // the browser's own menu
    e.preventDefault()
    setAt({ x: e.clientX, y: e.clientY, url })
  }
  const menu = at
    ? createPortal(
        <div
          ref={ref}
          className="menu"
          role="menu"
          data-testid="link-menu"
          style={{ left: at.x, top: at.y }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {ctx?.openInAgentBrowser && (
            <button
              type="button"
              role="menuitem"
              data-testid="link-menu-agent-browser"
              onClick={() => {
                setAt(null)
                ctx.openInAgentBrowser?.(at.url)
              }}
            >
              Open in agent browser
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            data-testid="link-menu-external"
            onClick={() => {
              setAt(null)
              // The desktop shell sends a new window to the system browser.
              window.open(at.url, '_blank', 'noopener,noreferrer')
            }}
          >
            Open in browser (external)
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="link-menu-copy"
            onClick={() => {
              setAt(null)
              void navigator.clipboard.writeText(at.url).catch(() => undefined)
            }}
          >
            Copy link address
          </button>
        </div>,
        document.body
      )
    : null
  return { onContextMenu, menu }
}
