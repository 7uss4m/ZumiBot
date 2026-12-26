import { useCallback, useMemo, useRef, useState } from 'react'
import type { PinnedMiniApp } from '@zumibot/shared/miniApps'
import type { ChatMeta } from '@zumibot/shared/types'
import type { Workflow } from '@zumibot/shared/workflows'
import { api } from '../api'
import { filterMiniApps, miniAppFormatLabel, sortMiniApps } from '../state/miniApps'
import { folderName } from '../state/sidebarTree'
import { useDismiss } from '../useDismiss'
import { useFitInViewport } from '../useFitInViewport'
import { HistoryButtons } from './HistoryButtons'
import { MiniAppDeleteDialog, MiniAppPermissionsDialog } from './MiniAppView'
import { RailGlyph } from './Rail'
import { Glyph } from './Sidebar'
import { SidebarToggle } from './SidebarToggle'

const MENU_WIDTH = 196

interface RowMenu {
  app: PinnedMiniApp
  left: number
  top: number
  above: number
}

interface Props {
  open: boolean
  onClose: () => void
  apps: readonly PinnedMiniApp[]
  chats: readonly ChatMeta[]
  workflows: readonly Workflow[]
  selectedId: string | null
  onOpen: (id: string) => void
  onOpenSourceChat: (chatId: string) => void
  onAppUpdated: (app: PinnedMiniApp) => void
  onResetState?: (appId: string) => void
  onDeleted: (appId: string) => void
  onError: (e: unknown) => void
}

/** The Apps column, in the sidebar's place: search box, pinned Mini-Apps (title + folder basename), and `⋯` row menu. */
export function AppsSidebar({
  open,
  onClose,
  apps,
  chats,
  workflows,
  selectedId,
  onOpen,
  onOpenSourceChat,
  onAppUpdated,
  onResetState,
  onDeleted,
  onError
}: Props) {
  const [query, setQuery] = useState('')
  const [menu, setMenu] = useState<RowMenu | null>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [permissionsAppId, setPermissionsAppId] = useState<string | null>(null)
  const [deleteAppId, setDeleteAppId] = useState<string | null>(null)

  const menuRef = useRef<HTMLDivElement>(null)
  const closeMenu = useCallback(() => setMenu(null), [])
  useDismiss(menu !== null, closeMenu, menuRef)
  useFitInViewport(menuRef, menu, menu?.above)

  const rows = useMemo(() => filterMiniApps(sortMiniApps(apps), query), [apps, query])
  const permissionsApp = permissionsAppId ? (apps.find((a) => a.id === permissionsAppId) ?? null) : null
  const deleteApp = deleteAppId ? (apps.find((a) => a.id === deleteAppId) ?? null) : null

  const commitRename = (app: PinnedMiniApp, nextTitle: string): void => {
    setRenamingId(null)
    const trimmed = nextTitle.trim()
    if (!trimmed || trimmed === app.title) return
    api.miniapps.update(app.id, { title: trimmed }).then(onAppUpdated, onError)
  }

  const openRowMenu = (app: PinnedMiniApp, button: HTMLButtonElement): void => {
    if (menu?.app.id === app.id) {
      setMenu(null)
      return
    }
    const r = button.getBoundingClientRect()
    const left = Math.max(8, Math.min(r.right - MENU_WIDTH, window.innerWidth - MENU_WIDTH - 8))
    setMenu({ app, left, top: r.bottom + 4, above: r.top - 4 })
  }

  const menuSourceExists = menu !== null && menu.app.chatId !== null && chats.some((c) => c.id === menu.app.chatId)

  return (
    <aside className={open ? 'sidebar open' : 'sidebar'} id="sidebar" data-testid="apps-sidebar">
      <div className="sidebar-head">
        <HistoryButtons />
        <h2 className="sidebar-title">Apps</h2>
        <span className="count-badge" aria-label={`${apps.length} apps`}>
          {apps.length}
        </span>
        <span className="grow" />
        <SidebarToggle />
        <button
          type="button"
          className="head-btn nav-close"
          data-testid="nav-close"
          aria-label="Close sidebar"
          data-tip="Close sidebar"
          onClick={onClose}
        >
          <Glyph name="close" />
        </button>
      </div>
      <div className="apps-search">
        <div className="search">
          <Glyph name="search" />
          <input
            className="search-input"
            data-testid="apps-search-input"
            type="text"
            value={query}
            placeholder="Search apps"
            aria-label="Search apps"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && query) {
                e.stopPropagation()
                setQuery('')
              }
            }}
          />
          {query && (
            <button type="button" className="search-close" aria-label="Clear search" data-tip="Clear search" onClick={() => setQuery('')}>
              <Glyph name="close" />
            </button>
          )}
        </div>
      </div>
      <nav className="agent-list routine-list" aria-label="Pinned Mini-Apps">
        {rows.map((app) => {
          const selected = app.id === selectedId
          const menuOpen = menu?.app.id === app.id
          return (
            <div
              key={app.id}
              className={selected ? 'wf-row apps-row selected' : 'wf-row apps-row'}
              data-testid="app-row"
              data-app-id={app.id}
            >
              {renamingId === app.id ? (
                <input
                  key={app.id}
                  className="field rename apps-row-rename"
                  data-testid="app-rename-input"
                  defaultValue={app.title}
                  aria-label="Mini-App title"
                  autoFocus
                  onFocus={(e) => e.target.select()}
                  onBlur={() => setRenamingId(null)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing) commitRename(app, e.currentTarget.value)
                    else if (e.key === 'Escape') setRenamingId(null)
                  }}
                />
              ) : (
                <>
                  <button type="button" className="routine-row" aria-current={selected ? 'page' : undefined} onClick={() => onOpen(app.id)}>
                    <span className="routine-ic">
                      <RailGlyph name="apps" className="glyph" />
                    </span>
                    <span className="routine-text">
                      <span className="routine-name">
                        <span className="routine-name-text">{app.title}</span>
                      </span>
                      <span className="routine-sub">
                        {app.cwd ? `${folderName(app.cwd)} · ${miniAppFormatLabel(app.format)}` : miniAppFormatLabel(app.format)}
                      </span>
                    </span>
                  </button>
                  <div className="row-actions apps-row-actions">
                    <button
                      type="button"
                      className={menuOpen ? 'row-action more shown' : 'row-action more'}
                      data-testid="app-menu-button"
                      aria-label={`${app.title} options`}
                      aria-haspopup="menu"
                      aria-expanded={menuOpen}
                      data-tip="Options"
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => openRowMenu(app, e.currentTarget)}
                    >
                      <Glyph name="more" />
                    </button>
                  </div>
                </>
              )}
            </div>
          )
        })}
        {rows.length === 0 && (
          <p className="routine-empty">
            {query.trim() && apps.length > 0 ? 'No apps match.' : 'No pinned Mini-Apps yet. Pin one from any chat reply.'}
          </p>
        )}
      </nav>
      {/* Inside the aside, not portaled to body: on a phone the aside is a drawer (z-index 40, backdrop 39) that a
          body-level menu (z-index 20) would open under; `.sidebar:has(> .menu)` lifts it like the chats sidebar's. */}
      {menu && (
        <div
          ref={menuRef}
          className="menu apps-row-menu"
          role="menu"
          aria-label={`${menu.app.title} options`}
          data-testid="app-row-menu"
          style={{ left: menu.left, top: menu.top }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            data-testid="app-menu-rename"
            onClick={() => {
              const id = menu.app.id
              setMenu(null)
              setRenamingId(id)
            }}
          >
            <span className="menu-text">Rename</span>
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="app-menu-permissions"
            onClick={() => {
              const id = menu.app.id
              setMenu(null)
              setPermissionsAppId(id)
            }}
          >
            <span className="menu-text">Permissions</span>
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="app-menu-reset"
            onClick={() => {
              const id = menu.app.id
              setMenu(null)
              api.miniapps.setState(id, {}).then(() => onResetState?.(id), onError)
            }}
          >
            <span className="menu-text">Reset saved state</span>
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="app-menu-source-chat"
            disabled={!menuSourceExists}
            data-tip={!menuSourceExists ? (menu.app.chatId ? 'Source chat was deleted' : 'No source chat') : undefined}
            onClick={() => {
              const chatId = menu.app.chatId
              setMenu(null)
              if (chatId && menuSourceExists) onOpenSourceChat(chatId)
            }}
          >
            <span className="menu-text">Open source chat</span>
          </button>
          <div className="menu-sep" />
          <button
            type="button"
            role="menuitem"
            className="danger"
            data-testid="app-menu-delete"
            onClick={() => {
              const id = menu.app.id
              setMenu(null)
              setDeleteAppId(id)
            }}
          >
            <span className="menu-text">Delete</span>
          </button>
        </div>
      )}
      {permissionsApp && (
        <MiniAppPermissionsDialog
          app={permissionsApp}
          chats={chats}
          workflows={workflows}
          onUpdated={onAppUpdated}
          onError={onError}
          onClose={() => setPermissionsAppId(null)}
        />
      )}
      {deleteApp && (
        <MiniAppDeleteDialog
          app={deleteApp}
          onDeleted={() => {
            const id = deleteApp.id
            setDeleteAppId(null)
            onDeleted(id)
          }}
          onError={onError}
          onClose={() => setDeleteAppId(null)}
        />
      )}
    </aside>
  )
}
