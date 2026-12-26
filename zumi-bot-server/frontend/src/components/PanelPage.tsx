import { useMemo, useState } from 'react'
import { displayName } from '@zumibot/shared/agentName'
import { isUnread } from '@zumibot/shared/unread'
import { isGroup, type AgentSummary, type ChatMeta } from '@zumibot/shared/types'
import { memberAgents, workingMembers } from '../state/groupChat'
import { panelChats } from '../state/panel'
import { chatTitle } from '../state/sidebarTree'
import type { PanelShell } from '../usePanelShell'
import { BotIcon } from './BotIcon'
import { MemberStack } from './MemberStack'
import { MenuIcon } from './MenuIcon'
import { UiPrefSwitch } from './UiPrefSwitch'

// The app in Chrome's side panel (docs/architecture/chrome-extension.md): a list of chats, one chat, or a few settings.

function ChatIcon({ chat, agents, size }: { chat: ChatMeta; agents: AgentSummary[]; size: number }) {
  if (chat.group)
    return <MemberStack agents={memberAgents(chat.group.members, agents)} size={size} working={workingMembers(chat)} max={3} />
  const agent = agents.find((a) => a.name === chat.agentName)
  if (!agent) return null
  return (
    <BotIcon
      icon={agent.icon}
      color={agent.error === null ? agent.color : null}
      builtIn={agent.builtIn}
      working={chat.inFlight}
      size={size}
    />
  )
}

export function PanelHeader({
  chat,
  agents,
  shell,
  settings,
  onSettings,
  onBack
}: {
  chat: ChatMeta | null
  agents: AgentSummary[]
  shell: PanelShell
  /** The panel's settings are open, over the list or the chat. */
  settings: boolean
  onSettings: () => void
  onBack: () => void
}) {
  const title = settings ? 'Settings' : chat ? chatTitle(chat, agents) : 'ZumiBot'
  return (
    <>
      <header className="popout-head panel-head" data-testid="panel-head">
        {(chat || settings) && (
          <button
            type="button"
            className="head-btn popout-btn"
            data-testid="panel-back"
            aria-label={settings ? 'Back' : 'All chats'}
            data-tip={settings ? 'Back' : 'All chats'}
            onClick={onBack}
          >
            <MenuIcon name="arrowLeft" className="glyph" />
          </button>
        )}
        <div className="chat-title">
          {chat && !settings && <ChatIcon chat={chat} agents={agents} size={22} />}
          <h1 className="chat-title-text" data-tip={title}>
            {title}
          </h1>
        </div>
        <button
          type="button"
          className={shell.picking ? 'head-btn popout-btn open' : 'head-btn popout-btn'}
          data-testid="panel-pick"
          aria-label="Pick an element on the page"
          aria-pressed={shell.picking}
          data-tip="Pick an element on the page"
          onClick={shell.picking ? shell.cancel : shell.pick}
        >
          <MenuIcon name="cursor" className="glyph" />
        </button>
        {!settings && (
          <button
            type="button"
            className="head-btn popout-btn"
            data-testid="panel-settings-open"
            aria-label="Settings"
            data-tip="Settings"
            onClick={onSettings}
          >
            <MenuIcon name="settings" className="glyph" />
          </button>
        )}
      </header>
      {shell.picking && (
        <div className="connection-bar panel-note" role="status" data-testid="panel-picking">
          <span>Click an element on the page.</span>
          <button type="button" className="btn small" data-testid="panel-pick-cancel" onClick={shell.cancel}>
            Cancel (Esc)
          </button>
        </div>
      )}
      {shell.note && (
        <div className="connection-bar panel-note" role="alert" data-testid="panel-note">
          <span>{shell.note}</span>
          <button type="button" className="icon-btn" aria-label="Dismiss" onClick={shell.clearNote}>
            ✕
          </button>
        </div>
      )}
    </>
  )
}

/** The switches a paired browser may change; everything else is in ZumiBot's own Settings. */
export function PanelSettings() {
  return (
    <div className="panel-settings" data-testid="panel-settings">
      <div className="set-card">
        <UiPrefSwitch name="snow" />
        <UiPrefSwitch name="undoSend" />
        <UiPrefSwitch name="timeLeft" />
      </div>
      <p>These are the same switches as in ZumiBot: a change here shows there too. The theme and all other settings are in ZumiBot.</p>
    </div>
  )
}

export function PanelHome({
  chats,
  agents,
  loaded,
  waitingOn,
  shell,
  onOpen,
  onNew
}: {
  chats: ChatMeta[]
  agents: AgentSummary[]
  loaded: boolean
  /** Whether an agent waits for the user in this chat. */
  waitingOn: (chatId: string) => boolean
  shell: PanelShell
  onOpen: (chatId: string) => void
  onNew: (agentName: string) => void
}) {
  const [query, setQuery] = useState('')
  const [choosing, setChoosing] = useState(false)
  const rows = useMemo(() => panelChats(chats, agents, query), [chats, agents, query])
  const q = query.trim().toLowerCase()
  const starters = agents.filter(
    (a) => a.error === null && (q === '' || displayName(a.name).toLowerCase().includes(q) || a.name.includes(q))
  )
  return (
    <div className="panel-home" data-testid="panel-home">
      {shell.waiting.length > 0 && (
        <div className="panel-waiting" role="status" data-testid="panel-waiting">
          <span>Choose a chat for what you picked:</span>
          {shell.waiting.map((p) => (
            <span key={p.id} className="pick-chip">
              <span className="picker-text">{p.label}</span>
              <button type="button" className="attach-remove" aria-label={`Remove ${p.label}`} onClick={() => shell.drop(p.id)}>
                ✕
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="panel-tools">
        <input
          type="search"
          value={query}
          placeholder={choosing ? 'Search agents' : 'Search chats'}
          aria-label={choosing ? 'Search agents' : 'Search chats'}
          data-testid="panel-search"
          onChange={(e) => setQuery(e.target.value)}
        />
        <button
          type="button"
          className="btn"
          data-testid="panel-new"
          aria-expanded={choosing}
          onClick={() => {
            setChoosing(!choosing)
            setQuery('')
          }}
        >
          {choosing ? 'Cancel' : 'New chat'}
        </button>
      </div>
      <ul className="panel-list">
        {choosing
          ? starters.map((a) => (
              <li key={a.name}>
                <button type="button" className="panel-row" data-testid="panel-agent" data-agent={a.name} onClick={() => onNew(a.name)}>
                  <BotIcon icon={a.icon} color={a.color} builtIn={a.builtIn} working={false} size={24} />
                  <span className="panel-row-text">{displayName(a.name)}</span>
                </button>
              </li>
            ))
          : rows.map((c) => (
              <li key={c.id}>
                <button type="button" className="panel-row" data-testid="panel-chat" data-chat={c.id} onClick={() => onOpen(c.id)}>
                  <ChatIcon chat={c} agents={agents} size={24} />
                  <span className="panel-row-text">
                    <span className="panel-row-title">{chatTitle(c, agents)}</span>
                    <span className="panel-row-sub">
                      {waitingOn(c.id) ? 'Waiting for you' : c.inFlight ? 'Working…' : isGroup(c) ? 'Room' : displayName(c.agentName)}
                    </span>
                  </span>
                  {isUnread(c) && <span className="panel-dot" role="img" aria-label="New reply" />}
                </button>
              </li>
            ))}
      </ul>
      {loaded && (choosing ? starters : rows).length === 0 && (
        <p className="panel-empty">{choosing ? 'No agent found.' : q ? 'No chat found.' : 'No chats yet. Start one with New chat.'}</p>
      )}
    </div>
  )
}
