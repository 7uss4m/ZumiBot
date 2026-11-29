import { Fragment, type ReactNode } from 'react'
import { displayName } from '@zumibot/shared/agentName'
import type { PackReview, ReviewAgent, ReviewAutomation, ReviewSkill, ReviewStep, ReviewUse } from '@zumibot/shared/agentPackReview'
import { formatSize } from './gallery.ts'

// The wording of the app's import dialog (frontend/src/state/agentPackImport.ts IMPORT_TEXT), minus what only makes sense with
// a tick box. The site cannot import the app's text; keep the two in step when the dialog's wording changes.
const TEXT = {
  banner: 'Hooks, MCP servers and skills run commands on this machine. Only install packs you trust.',
  skills:
    'Skills are installed into ~/.claude/skills, so every agent and every terminal claude on this machine loads them, not only the ones in this pack.',
  automations: 'Workflows and routines are installed switched off. Turn them on after you have checked them.',
  blankValue: 'needs a value, set it in Agent Studio after install',
  dropped: "can't be read, won't be installed",
  removed: 'removed for safety',
  stepRule: 'Off until you tick them in the importer. Each lets a step use the tool without asking you; left unticked, it asks first.',
  localNetwork: 'Off until you tick them in the importer. Left unticked, the step reaches public addresses only.',
  keyGrant: "Picking a key gives this agent's tools, hooks and skills its value.",
  httpKeyGrant: 'Picking a key sends its value with the HTTP steps listed under it, to the address shown there.',
  chatPick: 'The prompts listed under a chat are posted there as your own messages when the workflow or routine runs.',
  noUse: 'Nothing in this pack uses it.',
  // The importer pre-ticks hooks and servers; step rules and local network start off (stepRule, localNetwork above).
  ticked: 'Ticked by default in the importer; untick one to leave it out.'
}

const DROPPED = { mcpServers: 'MCP servers', hooks: 'Hooks' } as const

// The card already shows the agent's look; listed here they would sit among the settings that matter. A removed one still shows.
const LOOK_KEYS = new Set(['color', 'icon'])
const otherSettings = (keys: ReviewAgent['otherKeys']) => keys.filter((k) => k.removed || !LOOK_KEYS.has(k.key))
const USE_CHARS = 160
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** The main agent first, as the importer lists them. */
function agentsInOrder(r: PackReview): ReviewAgent[] {
  return [...r.agents.filter((a) => a.packName === r.main), ...r.agents.filter((a) => a.packName !== r.main)]
}

/** One line for where a pick is used: `Workflow › Step: detail`, a long prompt cut (the full text is in the item above). */
function usedByLine(u: ReviewUse): string {
  const detail = u.detail.length > USE_CHARS ? `${u.detail.slice(0, USE_CHARS)}…` : u.detail
  return `${u.item}${u.step === null ? '' : ` › ${u.step}`}: ${detail}`
}

/** A command with each argument on its own, so where one ends and the next begins is plain. */
function Command({ command, args }: { command: string | null; args: string[] }) {
  return (
    <span className="rv-cmd">
      {command !== null && <code>{command}</code>}
      {args.map((a, i) => (
        // A real space between the elements, so copied or crawled text reads `npx -y pkg`.
        <Fragment key={i}>
          {(command !== null || i > 0) && ' '}
          <code>{a}</code>
        </Fragment>
      ))}
    </span>
  )
}

function Pre({ text }: { text: string }) {
  return (
    // Focusable so the keyboard can scroll the box.
    <pre className="rv-pre" dir="auto" tabIndex={0}>
      {text}
    </pre>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  )
}

function Flag({ children }: { children: ReactNode }) {
  return <span className="rv-flag">{children}</span>
}

function Item({ summary, flags, children }: { summary: ReactNode; flags?: string[]; children: ReactNode }) {
  return (
    <details className="rv-item">
      <summary>
        <span className="rv-sum">{summary}</span>
        {flags && flags.length > 0 && (
          <span className="rv-flags">
            {flags.map((f) => (
              <span key={f} className="chip muted">
                {f}
              </span>
            ))}
          </span>
        )}
      </summary>
      <div className="rv-body">{children}</div>
    </details>
  )
}

function AgentItem({ a, isMain }: { a: ReviewAgent; isMain: boolean }) {
  const flags = [
    a.hooks.length > 0 && plural(a.hooks.length, 'hook'),
    a.servers.length > 0 && plural(a.servers.length, 'MCP server'),
    a.computerUse && 'computer use'
  ].filter((f): f is string => f !== false)
  const sub = `${a.engine}${a.model !== null ? ` · model ${a.model}` : ''}${a.commands.length > 0 ? ` · ${plural(a.commands.length, 'command')}` : ''}`
  return (
    <Item
      flags={flags}
      summary={
        <>
          <strong dir="auto">{displayName(a.packName)}</strong>
          {isMain && <span className="pill">main</span>} <span className="muted small-13">{sub}</span>
        </>
      }
    >
      {a.blocked !== null && <Flag>{a.blocked.length > 300 ? `${a.blocked.slice(0, 300)}…` : a.blocked}</Flag>}
      <dl className="rv-facts">
        {a.description !== '' && (
          <Fact label="Description">
            <span dir="auto">{a.description}</span>
          </Fact>
        )}
        <Fact label="Tools">{a.tools === null ? 'All tools' : a.tools.length === 0 ? 'None' : a.tools.join(', ')}</Fact>
        {a.acp !== null && (
          <Fact label="Launches">
            <Command command={a.acp.command} args={a.acp.args} />
          </Fact>
        )}
        {a.agui !== null && (
          <Fact label="Remote endpoint">
            <code>{a.agui.endpoint}</code>
          </Fact>
        )}
        {a.hooks.length > 0 && (
          <Fact label="Hooks">
            <p className="muted small-13">{TEXT.ticked}</p>
            <ul className="rv-list">
              {a.hooks.map((h) => (
                <li key={h.id}>
                  <span className="muted small-13">
                    {h.event}
                    {h.matcher !== '' ? ` · ${h.matcher}` : ''}
                  </span>
                  <code className="rv-block">{h.command}</code>
                </li>
              ))}
            </ul>
          </Fact>
        )}
        {a.servers.length > 0 && (
          <Fact label="MCP servers">
            <p className="muted small-13">{TEXT.ticked}</p>
            <ul className="rv-list">
              {a.servers.map((s) => (
                <li key={s.name}>
                  <strong>{s.name}</strong> {s.url !== null ? <code>{s.url}</code> : <Command command={s.command} args={s.args} />}
                  {s.envNames.length > 0 && <span className="muted small-13 rv-line">Uses {s.envNames.join(', ')}</span>}
                  {s.blank.map((n) => (
                    <span key={n} className="rv-warn rv-line">
                      <code>{n}</code> {TEXT.blankValue}
                    </span>
                  ))}
                </li>
              ))}
            </ul>
          </Fact>
        )}
        {a.dropped.map((d) => (
          <Fact key={d} label={DROPPED[d]}>
            <Flag>{TEXT.dropped}</Flag>
          </Fact>
        ))}
        {a.commands.length > 0 && (
          <Fact label="Commands">
            <ul className="rv-list">
              {a.commands.map((c) => (
                <li key={c.name}>
                  <strong>/{c.name}</strong> {c.description !== '' && <span className="muted small-13">{c.description}</span>}
                  {c.prompt !== '' && (
                    <details className="rv-more">
                      <summary>Prompt</summary>
                      <Pre text={c.prompt} />
                    </details>
                  )}
                </li>
              ))}
            </ul>
          </Fact>
        )}
        {a.plugins.length > 0 && <Fact label="Plugins">{a.plugins.map((p) => `${p.id} ${p.on ? 'on' : 'off'}`).join(', ')}</Fact>}
        {a.skillsOff.length > 0 && <Fact label="Skills switched off">{a.skillsOff.join(', ')}</Fact>}
        {a.memory !== null && <Fact label="Memory">{a.memory}</Fact>}
        {a.computerUse && (
          <Fact label="Computer use">
            <span className="rv-warn">On: this agent can see and control the desktop.</span>
          </Fact>
        )}
        {otherSettings(a.otherKeys).length > 0 && (
          <Fact label="Other settings">
            <ul className="rv-list">
              {otherSettings(a.otherKeys).map((k) => (
                <li key={k.key}>
                  <code>{k.key}</code> {k.removed && <Flag>{TEXT.removed}</Flag>}
                  {k.value !== '' && <Pre text={k.value} />}
                </li>
              ))}
            </ul>
          </Fact>
        )}
        {a.instructions.trim() !== '' && (
          <Fact label="Instructions">
            <details className="rv-more">
              <summary>What the agent is told</summary>
              <Pre text={a.instructions} />
            </details>
          </Fact>
        )}
      </dl>
    </Item>
  )
}

function SkillItem({ s }: { s: ReviewSkill }) {
  const programs = s.files.filter((f) => f.exec).length
  return (
    <Item
      flags={programs > 0 ? [`${plural(programs, 'file')} run as a program`] : []}
      summary={
        <>
          <strong>{s.name}</strong> <span className="muted small-13">{plural(s.files.length, 'file')}</span>
        </>
      }
    >
      {s.blocked !== null && <Flag>{s.blocked.length > 300 ? `${s.blocked.slice(0, 300)}…` : s.blocked}</Flag>}
      {s.description !== '' && (
        <p className="muted small-14" dir="auto">
          {s.description}
        </p>
      )}
      <ul className="rv-list">
        {s.files.map((f) => (
          <li key={f.path}>
            <code>{f.path}</code> <span className="muted small-13">{formatSize(f.bytes)}</span>
            {f.exec && <Flag> runs as a program</Flag>}
          </li>
        ))}
      </ul>
    </Item>
  )
}

function StepList({ steps, review }: { steps: ReviewStep[]; review: PackReview }) {
  return (
    <ul className="rv-list">
      {steps.map((s) => {
        const key = s.http?.key ?? null
        const keyLabel = key === null ? null : (review.httpKeys.find((k) => k.id === key)?.label ?? key)
        const chat = s.chat === null ? null : (review.chats.find((c) => c.id === s.chat)?.label ?? s.chat)
        return (
          <li key={s.id}>
            <span dir="auto">{s.name || s.id}</span> <span className="muted small-13">({s.kind})</span>
            {s.http && (
              <span className="rv-line">
                <code>{`${s.http.method} ${s.http.url}`}</code>
                <span className="muted small-13 rv-line">
                  {s.http.headers.length === 0 ? 'No headers' : `Headers: ${s.http.headers.join(', ')}`}
                  {' · '}
                  {s.http.body ? 'Sends a body' : 'No body'}
                  {keyLabel !== null && ` · Uses the HTTP key ${keyLabel}`}
                </span>
              </span>
            )}
            {chat !== null && <span className="muted small-13 rv-line">In the chat {chat}</span>}
            {s.system !== null && (
              <details className="rv-more">
                <summary>System prompt</summary>
                <Pre text={s.system} />
              </details>
            )}
            {s.prompt !== null && (
              <details className="rv-more" open={s.kind === 'chat'}>
                <summary>{s.kind === 'chat' ? 'Posted as your own message in the picked chat' : 'Prompt'}</summary>
                <Pre text={s.prompt} />
              </details>
            )}
          </li>
        )
      })}
    </ul>
  )
}

/** The review names a routine's folder by its pack id ("in folder f1"); the reader knows it by the hint listed under Folders. */
function targetText(target: string, review: PackReview): string {
  const f = review.folders.find((x) => target.endsWith(` in folder ${x.id}`))
  return f ? `${target.slice(0, target.length - f.id.length)}${f.hint}` : target
}

function AutomationItem({ w, review, routine }: { w: ReviewAutomation; review: PackReview; routine: boolean }) {
  const callNames = w.calls.map((id) => review.workflows.find((x) => x.id === id)?.name ?? id)
  const hints = w.folders.map((id) => review.folders.find((f) => f.id === id)?.hint ?? id)
  const http = w.steps.filter((s) => s.http !== null).length
  const flags = [
    http > 0 && plural(http, 'HTTP step'),
    w.rules.length > 0 && plural(w.rules.length, 'step rule'),
    w.localNetwork.length > 0 && 'reaches your network'
  ].filter((f): f is string => f !== false)
  return (
    <Item
      flags={flags}
      summary={
        <>
          <strong dir="auto">{w.name}</strong> <span className="muted small-13">{w.trigger}</span>
        </>
      }
    >
      {w.blocked !== null && <Flag>{w.blocked.length > 300 ? `${w.blocked.slice(0, 300)}…` : w.blocked}</Flag>}
      <dl className="rv-facts">
        {w.agents.length > 0 && <Fact label="Agents">{w.agents.map(displayName).join(', ')}</Fact>}
        {w.steps.length > 0 && (
          <Fact label="Steps">
            <StepList steps={w.steps} review={review} />
          </Fact>
        )}
        {callNames.length > 0 && <Fact label="Calls">{callNames.join(', ')}</Fact>}
        {w.prompt !== '' && (
          <Fact label="Prompt">
            <Pre text={w.prompt} />
          </Fact>
        )}
        {w.target !== '' && (
          <Fact label="Runs">
            <span dir="auto">{targetText(w.target, review)}</span>
          </Fact>
        )}
        {hints.length > 0 && <Fact label="Folders">{hints.join(', ')}</Fact>}
        {w.needsChat !== null && (
          <Fact label="Chat">
            This {routine ? 'routine' : 'workflow'} runs in an existing chat, so you pick one when you import (
            {review.chats.find((x) => x.id === w.needsChat)?.label ?? w.needsChat}).
          </Fact>
        )}
        {w.droppedFilters.length > 0 && (
          <Fact label="Left out">
            <Flag>Event filter not carried over: {w.droppedFilters.join(', ')}</Flag>
          </Fact>
        )}
        {w.rules.length > 0 && (
          <Fact label="Step rules">
            <p className="muted small-13">{TEXT.stepRule}</p>
            <ul className="rv-list">
              {w.rules.map((r) => (
                <li key={`${r.stepId}/${r.index}`}>
                  {r.tool}
                  {r.command !== null && (
                    <>
                      {' '}
                      <code>{r.command}</code>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </Fact>
        )}
        {w.localNetwork.length > 0 && (
          <Fact label="Reaches this network">
            <p className="muted small-13">{TEXT.localNetwork}</p>
            <ul className="rv-list">
              {w.localNetwork.map((n) => (
                <li key={n.stepId}>
                  <code>{n.url}</code>
                </li>
              ))}
            </ul>
          </Fact>
        )}
      </dl>
    </Item>
  )
}

function Group({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <div className="rv-group">
      <h4 className="rv-group-h">{title}</h4>
      {note !== undefined && <p className="muted small-13">{note}</p>}
      {children}
    </div>
  )
}

function UseList({ lines }: { lines: string[] }) {
  return (
    <ul className="rv-list muted small-13">
      {lines.length === 0 ? (
        <li>{TEXT.noUse}</li>
      ) : (
        lines.map((l, n) => (
          <li key={n} dir="auto">
            {l}
          </li>
        ))
      )}
    </ul>
  )
}

function keySourceLine(s: PackReview['keys'][number]['sources'][number]): string {
  const who = displayName(s.agent)
  switch (s.kind) {
    case 'ref':
      return `${who}: MCP server ${s.servers.join(', ')}`
    case 'agui':
      return `${who}: the sign-in key of its remote endpoint`
    case 'acp':
      return `${who}: its sign-in keys`
    case 'claimed':
      return `${who}: the pack says it reads this as an environment variable (nothing in its files uses it)`
  }
}

/** What the importer will ask the reader to pick. The review was made on an empty machine, so there is nothing to pre-fill: each starts at none. */
function Asked({ review }: { review: PackReview }) {
  const used = (list: { id: string; label: string; usedBy: ReviewUse[] }[], title: string, note: string) =>
    list.length > 0 && (
      <Group title={title} note={note}>
        {list.map((k) => (
          <Item key={k.id} summary={<span dir="auto">{k.label}</span>}>
            <UseList lines={k.usedBy.map(usedByLine)} />
          </Item>
        ))}
      </Group>
    )
  const none =
    review.keys.length + review.folders.length + review.httpKeys.length + review.chats.length + review.emailAccounts.length === 0
  return (
    <section className="rv-section" aria-labelledby="rv-asked">
      <h3 className="rv-h" id="rv-asked">
        What you'll be asked for
      </h3>
      {none ? (
        <p className="muted small-14">Nothing: this pack needs no keys, folders, chats or accounts.</p>
      ) : (
        <p className="muted small-14">
          When you import, ZumiBot asks you to pick each of these. Every one starts at none, so nothing is granted unless you pick it.
        </p>
      )}
      {review.folders.length > 0 && (
        <Group
          title="Folders"
          note="You pick a folder on your machine for each one the pack uses. Required for any workflow or routine that uses it."
        >
          <ul className="rv-list">
            {review.folders.map((f) => (
              <li key={f.id}>
                Folder used as <code>{f.hint}</code>
              </li>
            ))}
          </ul>
        </Group>
      )}
      {review.keys.length > 0 && (
        <Group
          title="Keys"
          note={`You pick one of your API keys for each name an agent needs. Left at none, the server that needs it is skipped when it runs. ${TEXT.keyGrant}`}
        >
          {review.keys.map((k) => (
            <Item key={k.env} summary={<code>{k.env}</code>}>
              {k.sources.length > 0 ? (
                <ul className="rv-list muted small-13">
                  {k.sources.map((s, n) => (
                    <li key={n}>{keySourceLine(s)}</li>
                  ))}
                </ul>
              ) : (
                <p className="muted small-13">Needed by {k.agents.map(displayName).join(', ')}</p>
              )}
            </Item>
          ))}
        </Group>
      )}
      {used(
        review.httpKeys,
        'HTTP keys',
        `Keys for HTTP steps. Left at none, the field stays empty and the workflow will not run until you fix it in the editor. ${TEXT.httpKeyGrant}`
      )}
      {used(review.chats, 'Chats', `Chats and rooms the pack points at. ${TEXT.chatPick}`)}
      {used(review.emailAccounts, 'Email accounts', 'Logins from your Vault. Left at none, the field stays empty.')}
    </section>
  )
}

/** The review the app's importer shows, as read-only text: everything that will run or apply, so nothing is installed unseen. */
export function PackReviewView({ review }: { review: PackReview }) {
  return (
    <section className="pp-review col-16" aria-labelledby="rv-title">
      <h2 className="packs-h2" id="rv-title">
        What's inside
      </h2>
      <div className="rv-banner">
        <p>{TEXT.banner}</p>
        {review.skills.length > 0 && <p>{TEXT.skills}</p>}
      </div>

      <section className="rv-section" aria-labelledby="rv-agents">
        <h3 className="rv-h" id="rv-agents">
          Agents
        </h3>
        {agentsInOrder(review).map((a) => (
          <AgentItem key={a.packName} a={a} isMain={a.packName === review.main} />
        ))}
      </section>

      {review.skills.length > 0 && (
        <section className="rv-section" aria-labelledby="rv-skills">
          <h3 className="rv-h" id="rv-skills">
            Skills
          </h3>
          {review.skills.map((s) => (
            <SkillItem key={s.name} s={s} />
          ))}
        </section>
      )}

      {review.workflows.length > 0 && (
        <section className="rv-section" aria-labelledby="rv-workflows">
          <h3 className="rv-h" id="rv-workflows">
            Workflows
          </h3>
          <p className="muted small-14">{TEXT.automations}</p>
          {review.workflows.map((w) => (
            <AutomationItem key={w.id} w={w} review={review} routine={false} />
          ))}
        </section>
      )}

      {review.routines.length > 0 && (
        <section className="rv-section" aria-labelledby="rv-routines">
          <h3 className="rv-h" id="rv-routines">
            Routines
          </h3>
          {review.workflows.length === 0 && <p className="muted small-14">{TEXT.automations}</p>}
          {review.routines.map((r) => (
            <AutomationItem key={r.id} w={r} review={review} routine />
          ))}
        </section>
      )}

      <Asked review={review} />
    </section>
  )
}
