import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import type { MiniAppFormat, PinnedMiniApp } from '@zumibot/shared/miniApps'
import { api } from '../api'
import { errorMessage } from '../errors'
import { useMiniApps } from '../net/useMiniApps'
import { existingAppsForChat, isMiniAppCodeOversized, miniAppFormatLabel, type MiniAppScopeValue } from '../state/miniApps'
import { useDismiss } from '../useDismiss'
import { useFitInViewport } from '../useFitInViewport'
import { CopyCodeButton } from './CodeBlock'
import { MiniAppFrame } from './MiniAppFrame'

export interface MiniAppCardProps {
  format: MiniAppFormat
  title: string
  code: string
  scope: MiniAppScopeValue
}

const PIN_MENU_WIDTH = 220

function PinIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M5.5 2.5h5l-.75 3.75L11.75 8v1.25H8.6V13.5L8 14.25l-.6-.75V9.25H4.25V8l2-1.75z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function ExpandIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function CodeIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function ReloadIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M13 8a5 5 0 1 1-1.4-3.5M13 2.5v3h-3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="m4 4 8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  )
}

/**
 * Interactive inline Mini-App card rendered inside finished chat replies:
 * hosts `<MiniAppFrame>` clamped to 160–640 px with Pin (or Update existing), Expand modal, Source, and Reload.
 */
export function MiniAppCard({ format, title, code, scope }: MiniAppCardProps) {
  const { apps, reload } = useMiniApps()
  const existing = useMemo(() => existingAppsForChat(apps, scope.chatId), [apps, scope.chatId])
  const formatBadge = miniAppFormatLabel(format)
  const oversized = useMemo(() => isMiniAppCodeOversized(code), [code])

  const [showSource, setShowSource] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [reloadToken, setReloadToken] = useState(0)
  const [pinBusy, setPinBusy] = useState(false)
  const [pinNotice, setPinNotice] = useState<string | null>(null)
  const [pinError, setPinError] = useState<string | null>(null)
  const [pinMenu, setPinMenu] = useState<CSSProperties | null>(null)

  const pinMenuRef = useRef<HTMLDivElement>(null)
  const closePinMenu = useCallback(() => setPinMenu(null), [])
  useDismiss(pinMenu !== null, closePinMenu, pinMenuRef)
  useFitInViewport(pinMenuRef, pinMenu)

  useEffect(() => {
    if (pinMenu === null) return
    window.addEventListener('scroll', closePinMenu, true)
    return () => window.removeEventListener('scroll', closePinMenu, true)
  }, [pinMenu, closePinMenu])

  useEffect(() => {
    if (!pinNotice) return
    const timer = setTimeout(() => setPinNotice(null), 2500)
    return () => clearTimeout(timer)
  }, [pinNotice])

  useEffect(() => {
    if (!expanded) return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (document.querySelector('[data-testid="miniapp-confirm-backdrop"]')) return
      if (pinMenu !== null) return
      setExpanded(false)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      document.body.style.overflow = prevOverflow
      window.removeEventListener('keydown', onKey)
    }
  }, [expanded, pinMenu])

  const pinNew = async (): Promise<void> => {
    if (pinBusy || oversized) return
    setPinMenu(null)
    setPinBusy(true)
    setPinError(null)
    try {
      await api.miniapps.pin({
        title,
        format,
        code,
        chatId: scope.chatId,
        messageId: scope.messageId,
        cwd: scope.cwd
      })
      reload()
      setPinNotice('Pinned')
    } catch (err) {
      setPinError(errorMessage(err))
    } finally {
      setPinBusy(false)
    }
  }

  const updateExisting = async (target: PinnedMiniApp): Promise<void> => {
    if (pinBusy || oversized) return
    setPinMenu(null)
    setPinBusy(true)
    setPinError(null)
    try {
      await api.miniapps.update(target.id, {
        format,
        code,
        messageId: scope.messageId,
        cwd: scope.cwd
      })
      reload()
      setPinNotice(`Updated "${target.title}"`)
    } catch (err) {
      setPinError(errorMessage(err))
    } finally {
      setPinBusy(false)
    }
  }

  const onPinClick = (button: HTMLButtonElement): void => {
    if (pinBusy || oversized) return
    if (existing.length === 0) {
      void pinNew()
      return
    }
    if (pinMenu !== null) {
      setPinMenu(null)
      return
    }
    const r = button.getBoundingClientRect()
    const left = Math.max(8, Math.min(r.right - PIN_MENU_WIDTH, window.innerWidth - PIN_MENU_WIDTH - 8))
    setPinMenu({ left, top: r.bottom + 4 })
  }

  const pinButton = (testId: string) => (
    <button
      type="button"
      className="btn small miniapp-pin-btn"
      data-testid={testId}
      aria-label={existing.length > 0 ? 'Pin or update Mini-App' : 'Pin Mini-App'}
      data-tip={existing.length > 0 ? 'Pin as new or update existing' : 'Pin to Apps'}
      aria-haspopup={existing.length > 0 ? 'menu' : undefined}
      aria-expanded={existing.length > 0 ? pinMenu !== null : undefined}
      disabled={pinBusy || oversized}
      onMouseDown={(e) => {
        if (existing.length > 0) e.stopPropagation()
      }}
      onClick={(e) => onPinClick(e.currentTarget)}
    >
      <PinIcon />
      <span>{pinBusy ? 'Pinning…' : pinNotice ? pinNotice : existing.length > 0 ? 'Pin ▾' : 'Pin'}</span>
    </button>
  )

  const renderSourceAndReload = (prefix: string) => (
    <>
      <button
        type="button"
        className="icon-btn miniapp-tool-btn"
        data-testid={`${prefix}-source`}
        aria-label={showSource ? 'Show Mini-App' : 'Show source'}
        data-tip={showSource ? 'Show Mini-App' : 'Show source'}
        aria-pressed={showSource}
        onClick={() => setShowSource((s) => !s)}
      >
        <CodeIcon />
      </button>
      <button
        type="button"
        className="icon-btn miniapp-tool-btn"
        data-testid={`${prefix}-reload`}
        aria-label="Reload"
        data-tip="Reload"
        disabled={showSource || oversized}
        onClick={() => setReloadToken((n) => n + 1)}
      >
        <ReloadIcon />
      </button>
    </>
  )

  const renderBody = (fullHeight: boolean) => {
    if (oversized) {
      return (
        <div className="zumi-miniapp-error" data-testid="miniapp-oversized-error" role="alert">
          Mini-App source exceeds the 200 KiB size limit.
        </div>
      )
    }
    if (showSource) {
      return (
        <div className="miniapp-source-wrap" data-testid="miniapp-source-view">
          <pre className="miniapp-source">
            <code>{code}</code>
          </pre>
          <CopyCodeButton text={() => code} />
        </div>
      )
    }
    return (
      <MiniAppFrame
        format={format}
        code={code}
        title={title}
        chatId={scope.chatId}
        reloadToken={reloadToken}
        minHeight={160}
        maxHeight={640}
        initialHeight={360}
        fullHeight={fullHeight}
      />
    )
  }

  return (
    <section className="miniapp-card" data-testid="miniapp-card" aria-label={title}>
      <header className="miniapp-card-head">
        <div className="miniapp-card-meta">
          <span className="miniapp-card-title" data-testid="miniapp-card-title" data-tip={title}>
            {title}
          </span>
          <span className="miniapp-badge" data-testid="miniapp-card-badge">
            {formatBadge}
          </span>
        </div>
        <div className="miniapp-card-actions">
          {pinButton('miniapp-pin')}
          <button
            type="button"
            className="icon-btn miniapp-tool-btn"
            data-testid="miniapp-expand"
            aria-label="Expand"
            data-tip="Expand"
            onClick={() => setExpanded(true)}
          >
            <ExpandIcon />
          </button>
          {renderSourceAndReload('miniapp')}
        </div>
      </header>
      {pinError && (
        <div className="miniapp-card-error" data-testid="miniapp-pin-error" role="alert">
          {pinError}
        </div>
      )}
      <div className="miniapp-card-body">
        {expanded ? <div className="miniapp-expanded-placeholder">Open in expanded view</div> : renderBody(false)}
      </div>
      {expanded &&
        typeof document !== 'undefined' &&
        createPortal(
          <div className="miniapp-modal" role="dialog" aria-modal="true" aria-label={title} data-testid="miniapp-expand-modal">
            <header className="miniapp-modal-bar">
              <div className="miniapp-card-meta">
                <span className="miniapp-card-title" data-tip={title}>
                  {title}
                </span>
                <span className="miniapp-badge">{formatBadge}</span>
              </div>
              <div className="miniapp-card-actions">
                {pinButton('miniapp-modal-pin')}
                {renderSourceAndReload('miniapp-modal')}
                <button
                  type="button"
                  className="icon-btn miniapp-tool-btn"
                  data-testid="miniapp-modal-close"
                  aria-label="Close"
                  data-tip="Close"
                  onClick={() => setExpanded(false)}
                >
                  <CloseIcon />
                </button>
              </div>
            </header>
            {pinError && (
              <div className="miniapp-card-error" role="alert">
                {pinError}
              </div>
            )}
            <div className="miniapp-modal-body">{renderBody(true)}</div>
          </div>,
          document.body
        )}
      {pinMenu &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={pinMenuRef}
            className="menu miniapp-pin-menu"
            role="menu"
            aria-label="Pin Mini-App"
            data-testid="miniapp-pin-menu"
            style={pinMenu}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <button type="button" role="menuitem" data-testid="miniapp-pin-new" onClick={() => void pinNew()}>
              <span className="menu-text">Pin as new</span>
            </button>
            <div className="menu-sep" />
            <div className="menu-label">Update existing</div>
            {existing.map((item) => (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                data-testid="miniapp-pin-update"
                data-app-id={item.id}
                onClick={() => void updateExisting(item)}
              >
                <span className="menu-text">Update &ldquo;{item.title}&rdquo;</span>
              </button>
            ))}
          </div>,
          document.body
        )}
    </section>
  )
}
