import { displayName } from '@zumibot/shared/frontmatter'
import type { PackChoices, ReviewAgent } from '@zumibot/shared/agentPackReview'
import { IMPORT_TEXT, reasonOf, setHook, setRename, setServer } from '../state/agentPackImport'
import { Command } from './AgentPackExport'

interface Props {
  a: ReviewAgent
  isMain: boolean
  c: PackChoices
  busy: boolean
  /** The rename field's name is refused (invalid, taken or used twice). */
  nameBad: boolean
  onTick: (packName: string, on: boolean) => void
  onChoices: (next: (c: PackChoices) => PackChoices) => void
}

const DROPPED = { mcpServers: 'MCP servers', hooks: 'Hooks' } as const

/**
 * One agent of the pack: everything that will run or apply (tools, commands with their prompts, hooks and MCP servers as tick rows with
 * their exact command, launch, plugins, memory, instructions), so that nothing is installed unseen. A blocked agent is greyed with its reason.
 */
export function AgentSection({ a, isMain, c, busy, nameBad, onTick, onChoices }: Props) {
  const ch = c.agents[a.packName]
  const on = ch?.install === true
  const blocked = a.blocked !== null
  const id = a.packName
  return (
    <section className={`pack-item pack-agent${on ? '' : ' off'}${blocked ? ' blocked' : ''}`} data-testid={`import-agent-${id}`}>
      <label className="pack-row pack-row-head">
        <input
          type="checkbox"
          data-testid={`import-agent-tick-${id}`}
          checked={on}
          disabled={busy || blocked}
          onChange={(e) => onTick(id, e.target.checked)}
        />
        <span className="pack-row-text">
          <span>
            <strong dir="auto">{displayName(id)}</strong>
            {isMain && <span className="pack-tag">main</span>}{' '}
            <span className="pack-sub">
              {a.engine}
              {a.model !== null ? ` · model ${a.model}` : ''}
              {a.commands.length > 0 ? ` · ${a.commands.length} ${a.commands.length === 1 ? 'command' : 'commands'}` : ''}
            </span>
          </span>
          {blocked && (
            <span className="pack-flag" data-testid={`import-blocked-${id}`}>
              {reasonOf(a.blocked ?? '')}
            </span>
          )}
        </span>
      </label>

      {a.clash && ch && (
        <label className="pack-field pack-rename">
          <span className="pack-sub">An agent with this name already exists. Install it as</span>
          <input
            className="field"
            data-testid={`import-rename-${id}`}
            value={ch.name}
            maxLength={100}
            spellCheck={false}
            autoCapitalize="none"
            autoComplete="off"
            aria-invalid={on && nameBad}
            disabled={busy || !on}
            onChange={(e) => onChoices((x) => setRename(x, id, e.target.value))}
          />
        </label>
      )}

      <dl className="pack-facts">
        {a.description !== '' && (
          <>
            <dt>Description</dt>
            <dd dir="auto">{a.description}</dd>
          </>
        )}
        <dt>Tools</dt>
        <dd>{a.tools === null ? 'All tools' : a.tools.length === 0 ? 'None' : a.tools.join(', ')}</dd>
        {a.acp !== null && (
          <>
            <dt>Launches</dt>
            <dd>
              <Command command={a.acp.command} args={a.acp.args} />
            </dd>
          </>
        )}
        {a.agui !== null && (
          <>
            <dt>Remote endpoint</dt>
            <dd>
              <code>{a.agui.endpoint}</code>
            </dd>
          </>
        )}
        {a.hooks.length > 0 && (
          <>
            <dt>Hooks</dt>
            <dd>
              <ul className="pack-list">
                {a.hooks.map((h) => (
                  <li key={h.id}>
                    <label className="pack-row">
                      <input
                        type="checkbox"
                        data-testid={`import-hook-${id}-${h.id}`}
                        checked={ch?.hooks[h.id] === true}
                        disabled={busy || !on}
                        onChange={(e) => onChoices((x) => setHook(x, id, h.id, e.target.checked))}
                      />
                      <span className="pack-row-text">
                        <span className="pack-sub">
                          {h.event}
                          {h.matcher !== '' ? ` · ${h.matcher}` : ''}
                        </span>
                        <code>{h.command}</code>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
        {a.servers.length > 0 && (
          <>
            <dt>MCP servers</dt>
            <dd>
              <ul className="pack-list">
                {a.servers.map((s) => (
                  <li key={s.name}>
                    <label className="pack-row">
                      <input
                        type="checkbox"
                        data-testid={`import-server-${id}-${s.name}`}
                        checked={ch?.servers[s.name] === true}
                        disabled={busy || !on}
                        onChange={(e) => onChoices((x) => setServer(x, id, s.name, e.target.checked))}
                      />
                      <span className="pack-row-text">
                        <span>
                          <strong>{s.name}</strong> {s.url !== null ? <code>{s.url}</code> : <Command command={s.command} args={s.args} />}
                        </span>
                        {s.envNames.length > 0 && <span className="pack-sub">Uses {s.envNames.join(', ')}</span>}
                        {s.blank.map((n) => (
                          <span key={n} className="pack-warn-text" data-testid={`import-blank-${id}-${s.name}-${n}`}>
                            <code>{n}</code> {IMPORT_TEXT.blankValue}
                          </span>
                        ))}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
        {a.dropped.map((d) => (
          <DroppedRow key={d} what={DROPPED[d]} />
        ))}
        {a.commands.length > 0 && (
          <>
            <dt>Commands</dt>
            <dd>
              <ul className="pack-list">
                {a.commands.map((cmd) => (
                  <li key={cmd.name}>
                    <strong>/{cmd.name}</strong> {cmd.description !== '' && <span className="pack-sub">{cmd.description}</span>}
                    {cmd.prompt !== '' && (
                      <details className="pack-more">
                        <summary>Prompt</summary>
                        <pre className="pack-pre" dir="auto">
                          {cmd.prompt}
                        </pre>
                      </details>
                    )}
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
        {a.plugins.length > 0 && (
          <>
            <dt>Plugins</dt>
            <dd>{a.plugins.map((p) => `${p.id} ${p.on ? 'on' : 'off'}`).join(', ')}</dd>
          </>
        )}
        {a.skillsOff.length > 0 && (
          <>
            <dt>Skills switched off</dt>
            <dd>{a.skillsOff.join(', ')}</dd>
          </>
        )}
        {a.memory !== null && (
          <>
            <dt>Memory</dt>
            <dd>{a.memory}</dd>
          </>
        )}
        {a.computerUse && (
          <>
            <dt>Computer use</dt>
            <dd className="pack-warn-text">On: this agent can see and control the desktop.</dd>
          </>
        )}
        {a.otherKeys.length > 0 && (
          <>
            <dt>Other settings</dt>
            <dd>
              <ul className="pack-list">
                {a.otherKeys.map((k) => (
                  <li key={k.key}>
                    <span className="pack-kv">
                      <code>{k.key}</code>
                      {k.removed && <span className="pack-flag">{IMPORT_TEXT.removed}</span>}
                      {k.value !== '' && !k.value.includes('\n') && k.value.length <= 80 && <code className="pack-val">{k.value}</code>}
                    </span>
                    {k.value !== '' && (k.value.includes('\n') || k.value.length > 80) && <pre className="pack-pre">{k.value}</pre>}
                  </li>
                ))}
              </ul>
            </dd>
          </>
        )}
        {a.instructions.trim() !== '' && (
          <>
            <dt>Instructions</dt>
            <dd>
              <details className="pack-more">
                <summary>What the agent is told</summary>
                <pre className="pack-pre" dir="auto">
                  {a.instructions}
                </pre>
              </details>
            </dd>
          </>
        )}
      </dl>
    </section>
  )
}

function DroppedRow({ what }: { what: string }) {
  return (
    <>
      <dt>{what}</dt>
      <dd className="pack-flag">{IMPORT_TEXT.dropped}</dd>
    </>
  )
}
