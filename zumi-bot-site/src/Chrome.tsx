import { useRef, type ReactNode } from 'react'
import { Bot } from './Bot.tsx'
import { GitHubMark } from './Glyph.tsx'
import { CONTACT_EMAIL, DOCS_URL, GITHUB_URL, HEADER_LINKS, PACKS_PATH, PRODUCT_HUNT_URL, SPONSOR_PATH, linkFor } from './siteLinks.ts'
import { useTheme } from './useTheme.ts'

/** A filled heart in the link's color; the link around it carries the name. */
export function Heart({ size = 16 }: { size?: number }) {
  return (
    <svg className="heart" width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 21c-.3 0-.6-.1-.8-.3C7.4 17.6 3 14 3 9.4 3 6.4 5.3 4 8.2 4c1.6 0 3 .8 3.8 2 .8-1.2 2.2-2 3.8-2C18.7 4 21 6.4 21 9.4c0 4.6-4.4 8.2-8.2 11.3-.2.2-.5.3-.8.3z" />
    </svg>
  )
}

/** Three bars: the phone menu's button. */
function MenuIcon() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M4 7h16M4 12h16M4 17h16" />
    </svg>
  )
}

/**
 * Where the section links go once the header has no room for them (960px and below). A <details>, so it opens before the
 * page hydrates and with no script at all; a picked link or Esc closes it again.
 */
function PhoneMenu({ onHome, current }: { onHome: boolean; current?: string }) {
  const menu = useRef<HTMLDetailsElement>(null)
  const close = () => menu.current?.removeAttribute('open')
  return (
    <details
      ref={menu}
      className="phone-menu"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && menu.current?.open) {
          close()
          menu.current.querySelector('summary')?.focus()
        }
      }}
    >
      <summary className="icon-btn" aria-label="Menu" title="Menu">
        <MenuIcon />
      </summary>
      <nav className="phone-menu-panel" aria-label="Sections" onClick={close}>
        {HEADER_LINKS.map((n) => (
          <a key={n.href} href={linkFor(n.href, onHome)} aria-current={n.href === current ? 'page' : undefined}>
            {n.label}
          </a>
        ))}
        <a href={DOCS_URL}>Docs</a>
        <a href={GITHUB_URL} rel="noopener noreferrer">
          GitHub
        </a>
      </nav>
    </details>
  )
}

/**
 * The header every page shares. `onHome` keeps the section links as in-page anchors; `cast` is the home page's;
 * `current` is the path of the page being shown, which gets `aria-current` in the nav.
 */
export function SiteHeader({ onHome, cast, current }: { onHome: boolean; cast?: ReactNode; current?: string }) {
  const theme = useTheme()
  const themeLabel = theme.dark ? 'Switch to light theme' : 'Switch to dark theme'
  return (
    <header className="top">
      <div className="wrap top-in">
        <a className="brand" href={onHome ? '#top' : '/'}>
          <Bot zumi size={30} />
          <span>ZumiBot</span>
        </a>
        <nav className="navlinks" aria-label="Sections">
          {HEADER_LINKS.map((n) => (
            <a key={n.href} href={linkFor(n.href, onHome)} aria-current={n.href === current ? 'page' : undefined}>
              {n.label}
            </a>
          ))}
          <a href={DOCS_URL}>Docs</a>
        </nav>
        <div className="top-end">
          {cast}
          <a className="get-pill" href={linkFor('#download', onHome)}>
            Get it
          </a>
          <a
            className="icon-btn sponsor-btn"
            href={SPONSOR_PATH}
            aria-current={current === SPONSOR_PATH ? 'page' : undefined}
            aria-label="Sponsor ZumiBot"
            title="Sponsor ZumiBot"
          >
            <Heart size={19} />
          </a>
          <button type="button" className="icon-btn" onClick={theme.toggle} aria-label={themeLabel} title={themeLabel}>
            <Bot zumi size={26} asleep={theme.dark} />
          </button>
          <a
            className="icon-btn gh-btn"
            href={GITHUB_URL}
            rel="noopener noreferrer"
            aria-label="ZumiBot on GitHub"
            title="ZumiBot on GitHub"
          >
            <GitHubMark size={20} />
          </a>
          <PhoneMenu onHome={onHome} current={current} />
        </div>
      </div>
    </header>
  )
}

export function SiteFooter({ current }: { current?: string }) {
  return (
    <footer className="foot">
      <div className="wrap foot-in">
        <Bot zumi size={26} working tilt="a" />
        <p className="muted">
          A personal tool, built and used every day by{' '}
          <a href="https://mhdaljuboori.me/" rel="noopener noreferrer">
            Mohammed Al-Juboori
          </a>
          .
        </p>
        <nav className="foot-links" aria-label="Links">
          <a href={DOCS_URL}>Docs</a>
          <a href={PACKS_PATH} aria-current={current === PACKS_PATH ? 'page' : undefined}>
            Packs
          </a>
          <a href={SPONSOR_PATH}>Sponsor</a>
          <a href={PRODUCT_HUNT_URL} target="_blank" rel="noopener noreferrer">
            Product Hunt
          </a>
          <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
        </nav>
      </div>
    </footer>
  )
}
