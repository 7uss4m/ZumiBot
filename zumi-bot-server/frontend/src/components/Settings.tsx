import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import type { Accent, AgentSummary, ThemePref } from '@zumibot/shared/types'
import { KEEP_WARM_CHAT_HOURS, KEEP_WARM_ROOM_HOURS, type KeepWarmSettings } from '@zumibot/shared/keepWarm'
import { DESKTOP_DOWNLOAD_URL } from '@zumibot/shared/desktopUpdate'
import { LICENSE_NAME, SPONSOR_URL } from '@zumibot/shared/sponsor'
import { GUIDE_URL } from '../state/starters'
import { api } from '../api'
import type { SettingsSection } from '../state/route'
import { editorTarget, loadSshHost, validSshHost } from '../state/editorLink'
import { saveTimeLeft, useTimeLeftOn } from '../state/timeLeftPref'
import { loadUndoSend, saveUndoSend } from '../state/undoSend'
import { moveActive } from '../state/commandPalette'
import { keepWarmLabel, mobileDevice, settingsLabel } from '../state/settings'
import { itemPath, searchableItems, searchSettings, type SettingsItem } from '../state/settingsSearch'
import type { EditorHandle } from './AgentEditor'
import { BackupSettings } from './BackupSettings'
import { ChannelsSettings } from './ChannelsSettings'
import { PeersSettings } from './PeersSettings'
import { RememberingSettings } from './RememberingSettings'
import { ConnectorsSettings } from './ConnectorsSettings'
import { DiagnosticsSettings } from './DiagnosticsSettings'
import { ExtensionsSettings } from './ExtensionsSettings'
import { IslandSettings } from './IslandSettings'
import { ChromeSettings } from './ChromeSettings'
import { InvitesSettings } from './InvitesSettings'
import { JevSettings } from './JevSettings'
import { LocalModelsSettings } from './LocalModelsSettings'
import { TwinSettings } from './TwinSettings'
import { MenuIcon, type MenuIconName } from './MenuIcon'
import { NotificationsSettings } from './NotificationsSettings'
import { Glyph } from './Sidebar'
import { AccentControl } from './AccentControl'
import { ThemeControl } from './ThemeControl'
import { TerminalSettings } from './TerminalSettings'
import { UsageView } from './UsageView'
import { VaultSettings } from './VaultSettings'
import { AuditLogSettings } from './AuditLogSettings'
import { VoiceSettings } from './VoiceSettings'
import { MemorySettings } from './MemorySettings'
import { LocalAiSettings } from './LocalAiSettings'
import { WebsiteSettings } from './WebsiteSettings'
import { SearchSelect } from './SearchSelect'
import { Markdown } from './Markdown'
import { desktopRow, desktopWorking, fallbackNotice, shellVersion } from '../state/desktopUpdate'
import { aboutLine, canCheck, canOfferRollBack, checkedLine, resultLine } from '../state/update'
import { checkUpdates, dismissMessage, startDesktopUpdate, startUpdate, useUpdate } from '../useUpdate'
import { useConnected } from '../useConnected'
import { setSnow, snowEnabled } from '../snow'
import { useSuggestedReplies } from '../useSuggestedReplies'

const ICONS: Record<SettingsSection, MenuIconName> = {
  general: 'sliders',
  notifications: 'bell',
  vault: 'lock',
  audit: 'fileText',
  'claude-code': 'settings',
  connectors: 'plug',
  channels: 'messagePlus',
  peers: 'globe',
  chrome: 'cursor',
  invites: 'users',
  website: 'browser',
  voice: 'mic',
  memory: 'sparkles',
  'local-ai': 'sparkles',
  local: 'cpu',
  jev: 'sparkles',
  twin: 'user',
  usage: 'chart',
  sync: 'sync',
  backup: 'archive',
  island: 'bot',
  account: 'user',
  diagnostics: 'activity',
  about: 'info'
}

const desktop = (): boolean => api.desktop !== null

interface NavProps {
  /** The small-screen drawer is out. */
  open: boolean
  onClose: () => void
  section: SettingsSection
  sections: SettingsSection[]
  backLabel: string
  /** Some chat waits on an approval, or holds an unseen reply: shown on Back, the way out to it. */
  pending: boolean
  unread: boolean
  /** A server with a sign-in: it has rows a local one lacks, which search leaves out there. */
  vps: boolean
  onSection: (section: SettingsSection) => void
  /** A search result: its section, scrolled to the item. */
  onItem: (item: SettingsItem) => void
  onBack: () => void
}

/** Settings' sidebar: the way back and the list of sections. It is the drawer on a small screen, like the chats sidebar. */
export function SettingsNav(p: NavProps) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const results = useRef<HTMLDivElement>(null)
  // `sections` is a new array each render; its names are what decide the list.
  const names = p.sections.join()
  const items = useMemo(() => searchableItems(names.split(',') as SettingsSection[], p.vps, desktop()), [names, p.vps])
  const hits = useMemo(() => searchSettings(items, query, desktop()), [items, query])
  const searching = query.trim() !== ''
  const search = (text: string): void => {
    setQuery(text)
    setActive(0)
    results.current?.scrollTo({ top: 0 })
  }
  const onKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Escape' && query !== '') {
      e.preventDefault()
      e.stopPropagation() // the search goes first; the next Esc is the page's
      search('')
    } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && hits.length > 0) {
      e.preventDefault()
      const next = moveActive(active, e.key === 'ArrowDown' ? 1 : -1, hits.length)
      setActive(next)
      results.current?.children[next]?.scrollIntoView({ block: 'nearest' })
    } else if (e.key === 'Enter' && hits[active]) {
      e.preventDefault()
      p.onItem(hits[active])
    }
  }
  return (
    <aside className={p.open ? 'sidebar settings-nav open' : 'sidebar settings-nav'} id="sidebar" data-testid="settings-nav">
      <div className="sidebar-head">
        <button type="button" className="settings-back" data-testid="settings-back" onClick={p.onBack}>
          <MenuIcon name="arrowLeft" />
          {p.backLabel}
          {p.pending && <span className="approval-badge compact" role="status" aria-label="Approval needed" data-tip="Approval needed" />}
          {!p.pending && p.unread && <span className="unread-dot" role="status" aria-label="Unread messages" data-tip="Unread messages" />}
        </button>
        <span className="grow" />
        <button
          type="button"
          className="head-btn nav-close"
          data-testid="nav-close"
          aria-label="Close sidebar"
          data-tip="Close sidebar"
          onClick={p.onClose}
        >
          <Glyph name="close" />
        </button>
      </div>
      <h2 className="settings-title">Settings</h2>
      <div className="settings-search">
        <div className="search">
          <Glyph name="search" />
          <input
            ref={input}
            className="search-input"
            type="text"
            role="combobox"
            aria-label="Search settings"
            aria-autocomplete="list"
            aria-expanded={searching && hits.length > 0}
            aria-controls="settings-results"
            aria-activedescendant={searching && hits.length > 0 ? `settings-hit-${active}` : undefined}
            autoComplete="off"
            spellCheck={false}
            placeholder="Search settings"
            data-testid="settings-search"
            value={query}
            onChange={(e) => search(e.target.value)}
            onKeyDown={onKey}
          />
          {query !== '' && (
            <button
              type="button"
              className="search-close"
              aria-label="Clear search"
              data-tip="Clear search"
              data-testid="settings-search-clear"
              onClick={() => {
                search('')
                input.current?.focus()
              }}
            >
              <Glyph name="close" />
            </button>
          )}
        </div>
      </div>
      {searching ? (
        <>
          <p className={hits.length === 0 ? 'settings-none' : 'sr-only'} role="status" data-testid="settings-search-status">
            {hits.length === 0 ? 'No settings match.' : `${hits.length} ${hits.length === 1 ? 'result' : 'results'}`}
          </p>
          <div ref={results} className="settings-list" id="settings-results" role="listbox" aria-label="Matching settings">
            {hits.map((item, i) => {
              const path = itemPath(item, desktop())
              return (
                <button
                  key={`${item.section}:${item.page ? '' : `${item.group ?? ''}:${item.label}`}`}
                  type="button"
                  id={`settings-hit-${i}`}
                  role="option"
                  tabIndex={-1}
                  aria-selected={i === active}
                  className="settings-item settings-hit"
                  data-testid="settings-hit"
                  onClick={() => {
                    setActive(i)
                    p.onItem(item)
                  }}
                >
                  <MenuIcon name={ICONS[item.section]} />
                  <span className="settings-hit-text">
                    <span>{item.label}</span>
                    {path !== '' && <span className="settings-hit-path">{path}</span>}
                  </span>
                </button>
              )
            })}
          </div>
        </>
      ) : (
        <nav className="settings-list" aria-label="Settings">
          {p.sections.map((s) => (
            <button
              key={s}
              type="button"
              className="settings-item"
              data-testid={`settings-nav-${s}`}
              aria-current={s === p.section ? 'page' : undefined}
              onClick={() => p.onSection(s)}
            >
              <MenuIcon name={ICONS[s]} />
              {settingsLabel(s, desktop())}
            </button>
          ))}
        </nav>
      )}
    </aside>
  )
}

function Row({ label, hint, children }: { label: string; hint?: string; children?: ReactNode }) {
  return (
    <div className="set-row">
      <span className="set-text">
        <span className="set-label">{label}</span>
        {hint && <span className="set-hint">{hint}</span>}
      </span>
      {children}
    </div>
  )
}

/** The ssh host "Open in VS Code" links use on a VPS. Saved on this device: each PC's ~/.ssh/config names it its own way. */
function EditorHostSetting() {
  const [host, setHost] = useState(loadSshHost)
  const bad = host.trim() !== '' && !validSshHost(host.trim())
  return (
    <>
      <h2 className="set-group">Open in VS Code</h2>
      <div className="set-card">
        <Row
          label="SSH host"
          hint={`File paths and Changes rows open in VS Code on this PC through Remote - SSH. Enter the host or alias your ssh config uses for this server (user@ allowed). Blank uses ${location.hostname}. Saved on this device only.`}
        >
          <input
            className="field"
            data-testid="vscode-ssh-host"
            aria-label="SSH host"
            aria-invalid={bad ? true : undefined}
            placeholder={location.hostname}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            value={host}
            onChange={(e) => {
              setHost(e.target.value)
              // A host that would break the link hides the links until it is fixed or cleared, never falls back silently.
              editorTarget.setHost(e.target.value, location.hostname)
            }}
          />
        </Row>
      </div>
    </>
  )
}

function GeneralSettings(p: {
  theme: ThemePref | null
  onThemeChange: (theme: ThemePref) => void
  accent: Accent | null
  onAccentChange: (accent: Accent) => void
  vps: boolean
  onOpenChat: (chatId: string) => void
}) {
  // null until read; read each time the section opens, so a change made in another tab shows, and again on each reconnect.
  const connected = useConnected()
  const [houseStyle, setHouseStyle] = useState<boolean | null>(null)
  useEffect(() => {
    if (connected) api.app.getHouseStyle().then(setHouseStyle, () => {})
  }, [connected])
  const toggleHouseStyle = (on: boolean) => {
    setHouseStyle(on)
    api.app.setHouseStyle(on).then(setHouseStyle, () => setHouseStyle(!on))
  }
  const [ackLine, setAckLine] = useState<boolean | null>(null)
  useEffect(() => {
    if (connected) api.app.getAckLine().then(setAckLine, () => {})
  }, [connected])
  const toggleAckLine = (on: boolean) => {
    setAckLine(on)
    api.app.setAckLine(on).then(setAckLine, () => setAckLine(!on))
  }
  const [aiTitles, setAiTitles] = useState<boolean | null>(null)
  useEffect(() => {
    if (connected) api.app.getAiTitles().then(setAiTitles, () => {})
  }, [connected])
  const toggleAiTitles = (on: boolean) => {
    setAiTitles(on)
    api.app.setAiTitles(on).then(setAiTitles, () => setAiTitles(!on))
  }
  const [welcomeBack, setWelcomeBack] = useState<boolean | null>(null)
  // This device's choice (localStorage), so it is known at once, no server round trip.
  const [undoSend, setUndoSend] = useState(loadUndoSend)
  const timeLeft = useTimeLeftOn()
  useEffect(() => {
    if (connected) api.app.getWelcomeBack().then(setWelcomeBack, () => {})
  }, [connected])
  const toggleWelcomeBack = (on: boolean) => {
    setWelcomeBack(on)
    api.app.setWelcomeBack(on).then(setWelcomeBack, () => setWelcomeBack(!on))
  }
  const [autoskill, setAutoskill] = useState<boolean | null>(null)
  useEffect(() => {
    if (connected) api.app.getAutoskill().then(setAutoskill, () => {})
  }, [connected])
  const toggleAutoskill = (on: boolean) => {
    setAutoskill(on)
    api.app.setAutoskill(on).then(setAutoskill, () => setAutoskill(!on))
  }
  // From the page's one watcher, so a change made in another tab shows here too; `pending` holds a click until it lands.
  const stored = useSuggestedReplies()
  const [pending, setPending] = useState<boolean | null>(null)
  const suggested = pending ?? stored
  const toggleSuggested = (on: boolean) => {
    setPending(on)
    // The server's broadcast reaches this tab's watcher before the call settles; a failure falls back to the stored value.
    api.app.setSuggestedReplies(on).then(
      () => setPending(null),
      () => setPending(null)
    )
  }
  const [snow, setSnowShown] = useState(snowEnabled)
  const [keepWarm, setKeepWarm] = useState<KeepWarmSettings | null>(null)
  useEffect(() => {
    if (connected) api.app.getKeepWarm().then(setKeepWarm, () => {})
  }, [connected])
  const changeKeepWarm = (next: KeepWarmSettings) => {
    const before = keepWarm
    setKeepWarm(next)
    api.app.setKeepWarm(next).then(setKeepWarm, () => setKeepWarm(before))
  }
  return (
    <div data-testid="settings-general">
      <h2 className="set-group">Appearance</h2>
      <div className="set-card">
        <Row label="Theme" hint="Light or dark colors. System follows the setting of your device.">
          <ThemeControl value={p.theme} onChange={p.onThemeChange} />
        </Row>
        <Row label="Color" hint="The app's main color, for buttons, highlights and picked rows. Blue unless you pick another.">
          <AccentControl value={p.accent} onChange={p.onAccentChange} />
        </Row>
        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Falling snow</span>
            <span className="set-hint">Light snow drifting over every page. Only for this browser.</span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            data-testid="snow"
            checked={snow}
            onChange={(e) => {
              setSnow(e.target.checked)
              setSnowShown(e.target.checked)
            }}
          />
        </label>
      </div>
      <h2 className="set-group">Replies</h2>
      <div className="set-card">
        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Easy-to-read replies</span>
            <span className="set-hint">
              Agents lead with the result, group by item, say each fact once, reply in your language and look up prices and other changing
              facts again each time. Applies from each chat's next message.
            </span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            data-testid="house-style"
            checked={houseStyle === true}
            disabled={houseStyle === null}
            onChange={(e) => toggleHouseStyle(e.target.checked)}
          />
        </label>
        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Suggested replies</span>
            <span className="set-hint">
              After a reply that asks you something, offer what you might send next. Uses a little of your plan for each one.
            </span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            data-testid="suggested-replies"
            checked={suggested === true}
            disabled={suggested === null}
            onChange={(e) => toggleSuggested(e.target.checked)}
          />
        </label>
        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Quick first line</span>
            <span className="set-hint">
              Open each reply with a short line on what the agent is about to do, while it works. Uses a little of your plan for each
              message.
            </span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            data-testid="ack-line"
            checked={ackLine === true}
            disabled={ackLine === null}
            onChange={(e) => toggleAckLine(e.target.checked)}
          />
        </label>
        <label className="set-row">
          <span className="set-text">
            <span className="set-label">AI chat names</span>
            <span className="set-hint">
              After a new chat's first reply, give it a short name that says what it is about. Uses a little of your plan for each chat.
              Rename with AI in a chat's menu works either way.
            </span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            data-testid="ai-titles"
            checked={aiTitles === true}
            disabled={aiTitles === null}
            onChange={(e) => toggleAiTitles(e.target.checked)}
          />
        </label>
        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Undo send</span>
            <span className="set-hint">
              After Send, an Undo pill shows for 5 seconds. Click it and the message goes back into the box before the turn starts. Set on
              this device only.
            </span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            data-testid="undo-send-switch"
            checked={undoSend}
            onChange={(e) => {
              saveUndoSend(e.target.checked)
              setUndoSend(e.target.checked)
            }}
          />
        </label>
        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Time left</span>
            <span className="set-hint">
              While an agent works, show a guess of how long is left, like “~2 min left”, based on its past replies. Set on this device
              only.
            </span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            data-testid="time-left-switch"
            checked={timeLeft}
            onChange={(e) => saveTimeLeft(e.target.checked)}
          />
        </label>
        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Welcome back card</span>
            <span className="set-hint">
              When you come back after a few hours away, one card shows what your agents shipped, what waits on you, what failed and what it
              cost. Each line opens its chat.
            </span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            data-testid="welcome-back-switch"
            checked={welcomeBack === true}
            disabled={welcomeBack === null}
            onChange={(e) => toggleWelcomeBack(e.target.checked)}
          />
        </label>
        <label className="set-row">
          <span className="set-text">
            <span className="set-label">Autoskill</span>
            <span className="set-hint">
              Spot multi-step requests you keep typing, like “check the PR, run the tests, post to Slack”, and offer in the Inbox to turn
              each into a skill or /command, drafted from your past chats. Reads your chats every few hours and uses a little of your plan.
            </span>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            data-testid="autoskill"
            checked={autoskill === true}
            disabled={autoskill === null}
            onChange={(e) => toggleAutoskill(e.target.checked)}
          />
        </label>
      </div>
      <RememberingSettings onOpenChat={p.onOpenChat} />
      <TerminalSettings />
      {p.vps && <EditorHostSetting />}
      {/* Folded: prompt-cache economics mean nothing on a first visit, and the defaults suit most people. */}
      <details className="set-advanced" data-testid="settings-advanced">
        <summary className="set-group">Advanced</summary>
        <h3 className="set-subgroup">Tokens</h3>
        <div className="set-card">
          <Row
            label="Keep rooms warm"
            hint="After a big room goes quiet, a tiny check every 55 minutes keeps each member's prompt cache alive, so coming back does not reload its whole context at full price. Costs about a fortieth of a reload per hour."
          >
            <SearchSelect
              className="field"
              data-testid="keep-warm-rooms"
              disabled={keepWarm === null}
              value={keepWarm?.roomHours ?? ''}
              onChange={(v) => keepWarm && changeKeepWarm({ ...keepWarm, roomHours: Number(v) })}
            >
              {KEEP_WARM_ROOM_HOURS.map((h) => (
                <option key={h} value={h}>
                  {keepWarmLabel(h)}
                </option>
              ))}
            </SearchSelect>
          </Row>
          <Row label="Keep chats warm" hint="The same for a big single chat. Chats are left alone sooner, so its window is shorter.">
            <SearchSelect
              className="field"
              data-testid="keep-warm-chats"
              disabled={keepWarm === null}
              value={keepWarm?.chatHours ?? ''}
              onChange={(v) => keepWarm && changeKeepWarm({ ...keepWarm, chatHours: Number(v) })}
            >
              {KEEP_WARM_CHAT_HOURS.map((h) => (
                <option key={h} value={h}>
                  {keepWarmLabel(h)}
                </option>
              ))}
            </SearchSelect>
          </Row>
        </div>
      </details>
    </div>
  )
}

function SyncSettings({ serverCount }: { serverCount: number }) {
  const shell = api.desktop
  const phone = !shell && mobileDevice(navigator.userAgent, navigator.maxTouchPoints ?? 0)
  return (
    <div data-testid="settings-sync">
      <div className="set-card">
        {shell?.sync ? (
          <Row
            label="Sync this PC and VPS"
            hint="Copies agents, skills, agent memory and plugins both ways. Tick Sync with chats and projects in the Sync window to also copy chats; the app then reconnects when it finishes."
          >
            <button type="button" className="btn" data-testid="sync" onClick={() => shell.sync?.()}>
              Sync…
            </button>
          </Row>
        ) : shell ? (
          <Row
            label="Sync this PC and VPS"
            hint="Update the ZumiBot desktop app to use Sync. Until then, run npm run sync from your source checkout (add -- --with-chats, with the app closed, to also copy chats)."
          />
        ) : phone ? (
          <Row
            label="Sync your PC and VPS"
            hint="Sync runs in the ZumiBot desktop app on your PC, so it can’t start from a phone or tablet. On the PC, choose Sync… in Settings › Sync & server."
          />
        ) : (
          <Row
            label="Sync this PC and VPS"
            hint="The ZumiBot desktop app on this PC handles sync: open it to choose your VPS connection, start sync and see progress. Your browser may ask permission to launch it. Keep the app open until sync finishes."
          >
            <a className="btn primary" href="zumibot://sync" data-testid="sync-open-desktop">
              Open ZumiBot
            </a>
          </Row>
        )}
      </div>
      {!shell && !phone && <p className="set-foot">Install the latest ZumiBot desktop app if it doesn’t open.</p>}
      {shell && (
        <>
          <h2 className="set-group">Server</h2>
          <div className="set-card">
            {/* With one server it stays as before; the shell opens the server list either way. */}
            {serverCount >= 2 ? (
              <Row label="Servers" hint="Add, remove or reorder the servers in this window.">
                <button type="button" className="btn" data-testid="switch-server" onClick={() => shell.switchServer()}>
                  Servers…
                </button>
              </Row>
            ) : (
              <Row label="Switch server" hint="Choose Local or a VPS for this app.">
                <button type="button" className="btn" data-testid="switch-server" onClick={() => shell.switchServer()}>
                  Switch server…
                </button>
              </Row>
            )}
          </div>
        </>
      )}
    </div>
  )
}

function AccountSettings({ vps }: { vps: boolean }) {
  if (!vps)
    return (
      <p className="set-intro" data-testid="settings-account">
        This server has no sign-in, so there is nothing to sign out of.
      </p>
    )
  return (
    <div data-testid="settings-account">
      <div className="set-card">
        <Row label="Sign out" hint="Signs this browser out.">
          <button type="button" className="btn" data-testid="sign-out" onClick={() => void api.session.signOut()}>
            Sign out
          </button>
        </Row>
        <Row label="Sign out everywhere" hint="Signs out every browser and device, this one too.">
          <button
            type="button"
            className="btn danger-outline"
            data-testid="sign-out-everywhere"
            onClick={() => void api.session.signOutEverywhere()}
          >
            Sign out everywhere
          </button>
        </Row>
      </div>
    </div>
  )
}

function AboutSettings() {
  const u = useUpdate()
  const s = u.status
  const [busy, setBusy] = useState(false)
  // One call at a time, so a double click cannot send two.
  const run = (call: () => Promise<unknown>): void => {
    if (busy) return
    setBusy(true)
    void call().finally(() => setBusy(false))
  }
  const can = s?.availability === 'ok'
  const rollable = s !== null && canOfferRollBack(s)
  const app = u.desktop && desktopRow(u.desktop)
  const appWorking = desktopWorking(u.desktop)
  const notice = fallbackNotice(
    shellVersion(desktop(), u.desktop, navigator.userAgent),
    s?.minDesktop,
    u.desktop,
    api.desktop?.desktopUpdate !== undefined
  )
  return (
    <div data-testid="settings-about">
      <div className="set-card">
        <Row label="ZumiBot">
          <span className="set-value" data-testid="about-version">
            Version {s?.current ?? __APP_VERSION__}
          </span>
        </Row>
        {u.desktop && app && (
          <Row label="Desktop app" hint={app.line}>
            <span className="set-actions">
              <span className="set-value" data-testid="about-desktop-version">
                Version {u.desktop.current}
              </span>
              {app.action === 'install' && (
                <button
                  type="button"
                  className="btn primary"
                  data-testid="about-desktop-install"
                  disabled={busy || u.pending || u.run !== null}
                  onClick={() => run(startDesktopUpdate)}
                >
                  {app.label}
                </button>
              )}
              {app.action === 'download' && (
                <a className="btn" href={DESKTOP_DOWNLOAD_URL} target="_blank" rel="noreferrer" data-testid="about-desktop-download">
                  {app.label}
                </a>
              )}
            </span>
          </Row>
        )}
        {notice && (
          <div className="set-row" data-testid="about-desktop-notice">
            <span className="set-hint">{notice}</span>
            <a className="btn" href={DESKTOP_DOWNLOAD_URL} target="_blank" rel="noreferrer">
              Download
            </a>
          </div>
        )}
        {s && (
          <>
            <Row label="Updates" hint={aboutLine(s)}>
              {can && (
                <span className="set-actions">
                  <button
                    type="button"
                    className="btn"
                    data-testid="about-check"
                    disabled={busy || !canCheck(s)}
                    onClick={() => run(checkUpdates)}
                  >
                    Check for updates
                  </button>
                  {s.newer && s.latest && (
                    <button
                      type="button"
                      className="btn primary"
                      data-testid="about-install"
                      disabled={busy || s.installing || u.pending || appWorking}
                      onClick={() => run(() => startUpdate('install'))}
                    >
                      Install update
                    </button>
                  )}
                </span>
              )}
            </Row>
            {can && (
              <>
                <Row label="Latest">
                  <span className="set-value" data-testid="about-latest">
                    {s.latest ? s.latest.version : 'Unknown'}
                  </span>
                </Row>
                <Row label="Last checked">
                  <span className="set-value" data-testid="about-checked">
                    {checkedLine(s.checkedAt)}
                  </span>
                </Row>
              </>
            )}
            {can && s.error && (
              <div className="set-block">
                <p className="set-note bad" data-testid="about-error">
                  {s.error}
                </p>
              </div>
            )}
            {u.message && (
              <div className="set-block">
                <p className="set-note bad" role="alert" data-testid="about-message">
                  {u.message}{' '}
                  <button type="button" className="btn small" onClick={dismissMessage}>
                    OK
                  </button>
                </p>
              </div>
            )}
            {can && s.newer && s.latest && s.latest.notes.trim() !== '' && (
              <div className="set-block">
                <span className="set-label">What's new in {s.latest.version}</span>
                <div className="about-notes" data-testid="about-notes">
                  <Markdown text={s.latest.notes} />
                </div>
              </div>
            )}
            {s.lastResult && (
              <div className="set-block" data-testid="about-result">
                <p className={s.lastResult.kind === 'failed' ? 'set-note bad' : 'set-hint'}>{resultLine(s.lastResult)}</p>
                {s.lastResult.logTail && <pre className="about-log">{s.lastResult.logTail}</pre>}
                {can && rollable && (
                  <div className="set-actions">
                    <button
                      type="button"
                      className="btn danger-outline"
                      data-testid="about-rollback"
                      disabled={busy || s.installing || u.pending || appWorking}
                      onClick={() => run(() => startUpdate('rollBack'))}
                    >
                      Roll back
                    </button>
                  </div>
                )}
              </div>
            )}
          </>
        )}
        {/* The guide's home after first run, when the home screen's "New here?" link is gone. */}
        <Row label="User guide" hint="How ZumiBot works: agents, approvals, rooms, routines and more.">
          <a className="btn" href={GUIDE_URL} target="_blank" rel="noreferrer" data-testid="about-guide">
            Open the guide
          </a>
        </Row>
        <div className="set-row">
          <span className="set-text">
            <span className="set-label">License</span>
            <span className="set-value about-license" data-testid="about-license">
              {LICENSE_NAME}
            </span>
            <span className="set-hint">Free to use, change and share. The one thing it rules out is selling ZumiBot.</span>
          </span>
        </div>
        <Row label="Sponsor" hint="ZumiBot is free, and it stays free. If it saves you time, a sponsorship helps keep it going.">
          <a className="btn" href={SPONSOR_URL} target="_blank" rel="noreferrer" data-testid="about-sponsor">
            Sponsor ZumiBot
          </a>
        </Row>
        <div className="set-block about-body">
          <p>
            ZumiBot is where you chat with your Claude Code agents. Every reply runs the real Claude Code with that agent, on the machine
            this server runs on.
          </p>
          <ul>
            <li>Chat with one agent, or bring several into a group chat where a moderator picks who answers next.</li>
            <li>Approve or deny each tool an agent wants to use, right in the chat.</li>
            <li>Ask Zumi Bot to create, edit or delete agents for you.</li>
            <li>Use it from any browser through your server, or on your own PC with the desktop app.</li>
          </ul>
        </div>
      </div>
      <p className="set-foot about-credit" data-testid="about-credit">
        Built by Mohammed Al-Juboori
        <a href="https://mhdaljuboori.me/" target="_blank" rel="noreferrer">
          mhdaljuboori.me
        </a>
      </p>
    </div>
  )
}

interface PageProps {
  section: SettingsSection
  vps: boolean
  theme: ThemePref | null
  onThemeChange: (theme: ThemePref) => void
  accent: Accent | null
  onAccentChange: (accent: Accent) => void
  agents: AgentSummary[]
  /** The chat the Usage section is filtered to (opened from a chat's cost chip). */
  usageChat: string | null
  usageChatTitle: string | null
  onClearUsageChat: () => void
  /** Opens ZumiBot Wrapped from the Usage page's heading. */
  onOpenWrapped: () => void
  onOpenChat: (chatId: string) => void
  /** Audit log's Show in chat: the chat, scrolled to the item. */
  onOpenItem: (chatId: string, itemId: string | null) => void
  chatTitle: (chatId: string) => string | null
  /** The open form's side of the unsaved-changes guard (the Vault and Claude Code sections'). */
  editorHandle: RefObject<EditorHandle | null>
  /** Opens another section through App's unsaved-changes guard (the links between Connectors and Claude Code). */
  onSection: (section: SettingsSection) => void
  /** Servers in the desktop window (1 without the fleet bridge): two or more call the button Servers…. */
  serverCount: number
}

/** The open Settings section, in the main area. */
export function SettingsPage(p: PageProps) {
  // Usage has its own heading row, with its filters beside it.
  if (p.section === 'usage') {
    return (
      <UsageView
        chatId={p.usageChat}
        chatTitle={p.usageChatTitle}
        agents={p.agents}
        onClearChat={p.onClearUsageChat}
        onOpenChat={p.onOpenChat}
        onOpenWrapped={p.onOpenWrapped}
      />
    )
  }
  return (
    <div className="settings-page" data-testid="settings-page" data-settings={p.section}>
      <div className="settings-inner">
        <h1 className="settings-h1">{settingsLabel(p.section, desktop())}</h1>
        {p.section === 'general' && (
          <GeneralSettings
            theme={p.theme}
            onThemeChange={p.onThemeChange}
            accent={p.accent}
            onAccentChange={p.onAccentChange}
            vps={p.vps}
            onOpenChat={p.onOpenChat}
          />
        )}
        {p.section === 'notifications' && <NotificationsSettings />}
        {p.section === 'vault' && <VaultSettings agents={p.agents} handle={p.editorHandle} />}
        {p.section === 'claude-code' && <ExtensionsSettings handle={p.editorHandle} onOpenConnectors={() => p.onSection('connectors')} />}
        {p.section === 'connectors' && <ConnectorsSettings agents={p.agents} onSection={p.onSection} />}
        {p.section === 'channels' && <ChannelsSettings agents={p.agents} />}
        {p.section === 'peers' && <PeersSettings agents={p.agents} />}
        {p.section === 'chrome' && <ChromeSettings />}
        {p.section === 'invites' && <InvitesSettings />}
        {p.section === 'website' && <WebsiteSettings agents={p.agents} />}
        {p.section === 'audit' && <AuditLogSettings chatTitle={p.chatTitle} onOpenItem={p.onOpenItem} />}
        {p.section === 'voice' && <VoiceSettings agents={p.agents} onSection={p.onSection} />}
        {p.section === 'memory' && <MemorySettings />}
        {p.section === 'local-ai' && <LocalAiSettings />}
        {p.section === 'local' && <LocalModelsSettings />}
        {p.section === 'jev' && <JevSettings />}
        {p.section === 'twin' && <TwinSettings />}
        {p.section === 'sync' && <SyncSettings serverCount={p.serverCount} />}
        {p.section === 'backup' && <BackupSettings />}
        {p.section === 'island' && <IslandSettings agents={p.agents} />}
        {p.section === 'account' && <AccountSettings vps={p.vps} />}
        {p.section === 'diagnostics' && <DiagnosticsSettings />}
        {p.section === 'about' && <AboutSettings />}
      </div>
    </div>
  )
}
