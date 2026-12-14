import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { MiniAppShareLink } from '@zumibot/shared/miniAppShare'
import type { MiniAppRefreshEvery, PinnedMiniApp } from '@zumibot/shared/miniApps'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import type { Workflow } from '@zumibot/shared/workflows'
import { api } from '../api'
import { miniAppFormatLabel } from '../state/miniApps'
import { MINIAPP_REFRESH_CHOICES, miniAppEmptyState } from '../state/miniAppView'
import {
  createMiniAppViewController,
  deriveMiniAppViewModel,
  initialMiniAppViewState,
  type MiniAppMenuPosition,
  type MiniAppViewState
} from '../state/miniAppViewController'
import { folderName } from '../state/sidebarTree'
import { useDismiss } from '../useDismiss'
import { useFitInViewport } from '../useFitInViewport'
import { CopyCodeButton } from './CodeBlock'
import { FolderIcon } from './FolderIcon'
import { MiniAppDeleteDialog, MiniAppPermissionsDialog } from './MiniAppDialogs'
import { MiniAppFrame } from './MiniAppFrame'
import { MiniAppShareDialog } from './MiniAppShareDialog'
import { MiniAppShareArea } from './MiniAppShareLinks'
import { Glyph } from './Sidebar'

export { MiniAppDeleteDialog, MiniAppPermissionsDialog }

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

interface Props {
  app: PinnedMiniApp | null
  requestedId: string | null
  loaded: boolean
  hasAnyApps: boolean
  chats: readonly ChatMeta[]
  agents?: readonly Pick<AgentSummary, 'name' | 'provider'>[]
  workflows: readonly Workflow[]
  externalReloadToken?: number
  onOpenSourceChat: (chatId: string) => void
  onAskUpdate: (app: PinnedMiniApp) => void
  onAskFix: (app: PinnedMiniApp, message: string) => void
  onAppUpdated: (app: PinnedMiniApp) => void
  onDeleted: (appId: string) => void
  onError: (e: unknown) => void
}

/**
 * Full-pane pinned Mini-App view for `/apps` and `/apps/<id>`: header actions, Refresh schedule,
 * live "Updated … ago" status, Permissions modal, source toggle, clear data/state, and sandboxed `<MiniAppFrame>`.
 */
export function MiniAppView({
  app,
  requestedId,
  loaded,
  hasAnyApps,
  chats,
  agents,
  workflows,
  externalReloadToken = 0,
  onOpenSourceChat,
  onAskUpdate,
  onAskFix,
  onAppUpdated,
  onDeleted,
  onError
}: Props) {
  const [view, setView] = useState<MiniAppViewState>(() => initialMiniAppViewState())
  const viewRef = useRef(view)
  viewRef.current = view
  const cbRef = useRef({ onAppUpdated, onError })
  cbRef.current = { onAppUpdated, onError }

  const patchView = useCallback((patch: Partial<MiniAppViewState> | ((prev: MiniAppViewState) => MiniAppViewState)) => {
    setView((prev) => (typeof patch === 'function' ? patch(prev) : { ...prev, ...patch }))
  }, [])

  const ctrlRef = useRef<ReturnType<typeof createMiniAppViewController> | null>(null)
  if (ctrlRef.current === null) {
    ctrlRef.current = createMiniAppViewController({
      api: api.miniapps,
      getState: () => viewRef.current,
      setState: patchView,
      onAppUpdated: (next) => cbRef.current.onAppUpdated(next),
      onError: (err) => cbRef.current.onError(err)
    })
  }
  const ctrl = ctrlRef.current

  const [share, setShare] = useState<{ resume: MiniAppShareLink | null } | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const refreshMenuRef = useRef<HTMLDivElement>(null)
  const closeMenu = useCallback(() => patchView({ menuPos: null }), [patchView])
  const closeRefreshMenu = useCallback(() => patchView({ refreshMenuPos: null }), [patchView])
  useDismiss(view.menuPos !== null, closeMenu, menuRef)
  useFitInViewport(menuRef, view.menuPos, view.menuPos?.above)
  useDismiss(view.refreshMenuPos !== null, closeRefreshMenu, refreshMenuRef)
  useFitInViewport(refreshMenuRef, view.refreshMenuPos, view.refreshMenuPos?.above)

  useEffect(() => {
    ctrl.resetForAppSwitch()
    return ctrl.bindApp(app?.id)
  }, [app?.id, ctrl])

  if (app === null) {
    if (!loaded) {
      return (
        <div className="routine-placeholder" data-testid="miniapp-view-loading">
          Loading…
        </div>
      )
    }
    const empty = miniAppEmptyState(requestedId, hasAnyApps)
    return (
      <div className="miniapp-empty" data-testid="miniapp-empty">
        <div className="miniapp-empty-card">
          <h2>{empty.title}</h2>
          <p>{empty.body}</p>
        </div>
      </div>
    )
  }

  const vm = deriveMiniAppViewModel(app, chats, view.dataUpdatedAt, view.nowTick, agents)

  return (
    <section className="miniapp-view" data-testid="miniapp-view" aria-label={app.title}>
      <header className="miniapp-view-head">
        <div className="miniapp-view-meta">
          {view.renaming ? (
            <input
              key={app.id}
              className="field rename miniapp-view-rename"
              data-testid="miniapp-view-rename-input"
              defaultValue={app.title}
              aria-label="Mini-App title"
              autoFocus
              onFocus={(e) => e.target.select()}
              onBlur={() => patchView({ renaming: false })}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) void ctrl.commitRename(app, e.currentTarget.value)
                else if (e.key === 'Escape') patchView({ renaming: false })
              }}
            />
          ) : (
            <h1 className="miniapp-view-title" data-testid="miniapp-view-title" data-tip={app.title}>
              {app.title}
            </h1>
          )}
          <span className="miniapp-badge" data-testid="miniapp-view-badge">
            {miniAppFormatLabel(app.format)}
          </span>
          {app.cwd && (
            <span className="miniapp-folder-chip" data-testid="miniapp-view-folder" data-tip={app.cwd}>
              <FolderIcon />
              <span>{folderName(app.cwd)}</span>
            </span>
          )}
          {vm.updatedLabel && (
            <span className="miniapp-updated-chip" data-testid="miniapp-view-updated">
              {vm.updatedLabel}
            </span>
          )}
        </div>
        <div className="miniapp-view-actions">
          {(vm.refreshAllowed || app.refresh) && (
            <button
              type="button"
              className="btn small"
              data-testid="miniapp-view-refresh"
              disabled={view.refreshBusy}
              aria-haspopup="menu"
              aria-expanded={view.refreshMenuPos !== null}
              data-tip={vm.refreshTip}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => ctrl.toggleRefreshMenu(e.currentTarget.getBoundingClientRect(), window.innerWidth)}
            >
              {vm.refreshLabel}
            </button>
          )}
          {app.refresh && (
            <button
              type="button"
              className="btn small"
              data-testid="miniapp-view-refresh-now"
              disabled={view.refreshBusy || !vm.refreshAllowed}
              onClick={() => void ctrl.runRefreshNow(app.id)}
            >
              Refresh now
            </button>
          )}
          <button
            type="button"
            className="btn small"
            data-testid="miniapp-view-source-chat"
            disabled={!vm.sourceChatExists}
            data-tip={vm.sourceChatTip}
            onClick={() => app.chatId && vm.sourceChatExists && onOpenSourceChat(app.chatId)}
          >
            Open source chat
          </button>
          <button
            type="button"
            className="btn small"
            data-testid="miniapp-view-ask-update"
            disabled={!vm.sourceChatExists}
            data-tip={vm.askUpdateTip}
            onClick={() => onAskUpdate(app)}
          >
            Ask agent to update
          </button>
          <button
            type="button"
            className="icon-btn miniapp-tool-btn"
            data-testid="miniapp-view-reload"
            aria-label="Reload"
            data-tip="Reload"
            disabled={view.showSource || vm.oversized}
            onClick={() => patchView((s) => ({ ...s, reloadToken: s.reloadToken + 1 }))}
          >
            <ReloadIcon />
          </button>
          <button
            type="button"
            className="icon-btn miniapp-tool-btn"
            data-testid="miniapp-view-source"
            aria-label={view.showSource ? 'Show Mini-App' : 'Show source'}
            data-tip={view.showSource ? 'Show Mini-App' : 'Show source'}
            aria-pressed={view.showSource}
            onClick={() => patchView((s) => ({ ...s, showSource: !s.showSource }))}
          >
            <CodeIcon />
          </button>
          <button
            type="button"
            className="icon-btn miniapp-tool-btn"
            data-testid="miniapp-view-more"
            aria-label="App options"
            data-tip="More"
            aria-haspopup="menu"
            aria-expanded={view.menuPos !== null}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => ctrl.toggleMenu(e.currentTarget.getBoundingClientRect(), window.innerWidth)}
          >
            <Glyph name="more" />
          </button>
        </div>
      </header>
      <MiniAppShareArea
        key={app.id}
        appId={app.id}
        onReview={() => setShare({ resume: null })}
        onResume={(link) => setShare({ resume: link })}
        onError={onError}
      />
      <div className="miniapp-view-body">
        {vm.oversized ? (
          <div className="zumi-miniapp-error" data-testid="miniapp-oversized-error" role="alert">
            Mini-App source exceeds the 200 KiB size limit.
          </div>
        ) : view.showSource ? (
          <div className="miniapp-source-wrap" data-testid="miniapp-view-source-panel">
            <pre className="miniapp-source">
              <code>{app.code}</code>
            </pre>
            <CopyCodeButton text={() => app.code} />
          </div>
        ) : (
          <MiniAppFrame
            key={app.id}
            app={app}
            chats={chats}
            workflows={workflows}
            reloadToken={view.reloadToken + externalReloadToken}
            fullHeight
            onAppUpdated={onAppUpdated}
          />
        )}
      </div>
      {view.refreshMenuPos && (
        <MiniAppRefreshMenu
          menuRef={refreshMenuRef}
          pos={view.refreshMenuPos}
          currentEvery={app.refresh?.every ?? null}
          refreshAllowed={vm.refreshAllowed}
          onChoose={(every) => void ctrl.chooseRefresh(app.id, every)}
        />
      )}
      {view.menuPos && (
        <MiniAppOptionsMenu
          menuRef={menuRef}
          pos={view.menuPos}
          onRename={() => patchView({ menuPos: null, renaming: true })}
          onShare={() => {
            patchView({ menuPos: null })
            setShare({ resume: null })
          }}
          onPermissions={() => patchView({ menuPos: null, permissionsOpen: true })}
          onResetState={() => void ctrl.resetState(app.id)}
          onClearData={() => void ctrl.clearData(app.id)}
          onDelete={() => patchView({ menuPos: null, confirmDelete: true })}
        />
      )}
      {share !== null && (
        <MiniAppShareDialog
          key={`${app.id}:${share.resume?.id ?? ''}`}
          app={app}
          resume={share.resume}
          onAskFix={vm.sourceChatExists ? (message) => onAskFix(app, message) : null}
          onClose={() => setShare(null)}
        />
      )}
      {view.permissionsOpen && (
        <MiniAppPermissionsDialog
          app={app}
          chats={chats}
          workflows={workflows}
          onUpdated={onAppUpdated}
          onError={onError}
          onClose={() => patchView({ permissionsOpen: false })}
        />
      )}
      {view.confirmDelete && (
        <MiniAppDeleteDialog
          app={app}
          onDeleted={() => {
            patchView({ confirmDelete: false })
            onDeleted(app.id)
          }}
          onError={onError}
          onClose={() => patchView({ confirmDelete: false })}
        />
      )}
    </section>
  )
}

function MiniAppRefreshMenu({
  menuRef,
  pos,
  currentEvery,
  refreshAllowed,
  onChoose
}: {
  menuRef: RefObject<HTMLDivElement | null>
  pos: MiniAppMenuPosition
  currentEvery: MiniAppRefreshEvery | null
  refreshAllowed: boolean
  onChoose: (every: MiniAppRefreshEvery | null) => void
}) {
  if (typeof document === 'undefined') return null
  return createPortal(
    <div
      ref={menuRef}
      className="menu miniapp-view-menu"
      role="menu"
      aria-label="Refresh schedule"
      data-testid="miniapp-refresh-menu"
      style={{ left: pos.left, top: pos.top }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {MINIAPP_REFRESH_CHOICES.map((opt) => {
        const active = currentEvery === opt.value
        return (
          <button
            key={opt.value ?? 'off'}
            type="button"
            role="menuitemradio"
            aria-checked={active}
            data-testid={`miniapp-refresh-opt-${opt.value ?? 'off'}`}
            disabled={opt.value !== null && !refreshAllowed}
            onClick={() => onChoose(opt.value)}
          >
            <span className="menu-text">
              {active ? '✓ ' : ''}
              {opt.label}
            </span>
          </button>
        )
      })}
    </div>,
    document.body
  )
}

function MiniAppOptionsMenu({
  menuRef,
  pos,
  onRename,
  onShare,
  onPermissions,
  onResetState,
  onClearData,
  onDelete
}: {
  menuRef: RefObject<HTMLDivElement | null>
  pos: MiniAppMenuPosition
  onRename: () => void
  onShare: () => void
  onPermissions: () => void
  onResetState: () => void
  onClearData: () => void
  onDelete: () => void
}) {
  if (typeof document === 'undefined') return null
  return createPortal(
    <div
      ref={menuRef}
      className="menu miniapp-view-menu"
      role="menu"
      aria-label="App options"
      data-testid="miniapp-view-menu"
      style={{ left: pos.left, top: pos.top }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <button type="button" role="menuitem" data-testid="miniapp-view-menu-rename" onClick={onRename}>
        <span className="menu-text">Rename</span>
      </button>
      <button type="button" role="menuitem" data-testid="miniapp-view-menu-share" onClick={onShare}>
        <span className="menu-text">Share app</span>
      </button>
      <button type="button" role="menuitem" data-testid="miniapp-view-menu-permissions" onClick={onPermissions}>
        <span className="menu-text">Permissions</span>
      </button>
      <button type="button" role="menuitem" data-testid="miniapp-view-menu-reset" onClick={onResetState}>
        <span className="menu-text">Reset saved state</span>
      </button>
      <button type="button" role="menuitem" data-testid="miniapp-view-menu-clear-data" onClick={onClearData}>
        <span className="menu-text">Clear data</span>
      </button>
      <div className="menu-sep" />
      <button type="button" role="menuitem" className="danger" data-testid="miniapp-view-menu-delete" onClick={onDelete}>
        <span className="menu-text">Delete</span>
      </button>
    </div>,
    document.body
  )
}
