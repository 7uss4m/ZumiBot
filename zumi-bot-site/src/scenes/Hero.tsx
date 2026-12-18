import { useState } from 'react'
import { AgentBot, Bot } from '../Bot.tsx'
import { Glyph, type GlyphName } from '../Glyph.tsx'
import { AGENTS, type AgentId } from '../showcase.ts'
import { PLATFORM_NAME, formatSize, type Pick, type Visitor } from '../downloads.ts'
import {
  DOCS_URL,
  PRODUCT_HUNT_BADGE_ALT,
  PRODUCT_HUNT_BADGE_DARK,
  PRODUCT_HUNT_BADGE_LIGHT,
  PRODUCT_HUNT_BADGE_URL
} from '../siteLinks.ts'

function AgentRow({
  id,
  desc,
  on = false,
  working = false,
  tag
}: {
  id: AgentId
  desc: string
  on?: boolean
  working?: boolean
  tag?: string
}) {
  return (
    <div className={on ? 'agrow on' : 'agrow'}>
      <AgentBot id={id} size={30} working={working} />
      <div className="grow ell">
        <div className="agname">
          {AGENTS[id].name}
          {tag && <span className="pill tag">{tag}</span>}
        </div>
        <div className="agdesc ell">{desc}</div>
      </div>
    </div>
  )
}

const RAIL: { glyph: GlyphName; on?: boolean; badge?: number }[] = [
  { glyph: 'search' },
  { glyph: 'bell' },
  { glyph: 'agents', on: true },
  { glyph: 'routines' },
  { glyph: 'workflows' },
  { glyph: 'todos', badge: 3 },
  { glyph: 'inbox' }
]

/** The app as it opens: rail and sidebar on the canvas, a chat in the floating pane, the island on the edge. */
function AppWindow() {
  return (
    <div className="win app">
      <div className="rail">
        <span className="rail-logo">
          <Bot zumi size={24} />
        </span>
        {RAIL.map((r) => (
          <span key={r.glyph} className={r.on ? 'ricon on' : 'ricon'}>
            <Glyph name={r.glyph} size={17} />
            {r.badge !== undefined && <span className="badge">{r.badge}</span>}
          </span>
        ))}
        <span className="rail-avatar">M</span>
      </div>

      <div className="side">
        <div className="sidehead">
          <span className="side-title">Agents</span>
          <span className="pill">8</span>
          <span className="side-btns">
            <span className="sqbtn">
              <Glyph name="plus" size={12} weight={2.2} />
            </span>
            <span className="sqbtn">
              <Glyph name="search" size={12} weight={2.2} />
            </span>
          </span>
        </div>
        <div className="grouphead">TIDEPOOL</div>
        <AgentRow id="planner" desc="Splits work into cards and hands them out" />
        <AgentRow id="coder" desc="Builds features and fixes bugs in web-app" working />
        <AgentRow id="reviewer" desc="Reads every diff before it merges" tag="CODEX" />
        <AgentRow id="ops" desc="Deploys, backups and the nightly jobs" working />
        <AgentRow id="wordsmith" desc="UI copy in English, French and Spanish" />
        <AgentRow id="clerk" desc="Sorts your mail and keeps the dates" on working />
        <div className="grouphead">ROOMS</div>
        <div className="agrow">
          <span className="stack">
            <span>
              <AgentBot id="planner" size={16} />
            </span>
            <span>
              <AgentBot id="reviewer" size={16} />
            </span>
            <span className="more">+2</span>
          </span>
          <div className="grow ell">
            <div className="agname ell small">Launch checklist · Nov 18</div>
            <div className="agdesc">web-app</div>
          </div>
        </div>
        <div className="side-foot">
          <div className="agrow">
            <Bot zumi size={30} />
            <div className="grow ell">
              <div className="agname">Zumi Bot</div>
              <div className="agdesc ell">Built-in. Makes agents, routines and workflows</div>
            </div>
          </div>
        </div>
      </div>

      <div className="pane">
        <div className="pane-head">
          <AgentBot id="clerk" size={22} />
          <strong>Inbox Clerk</strong>
          <span className="muted ell">school emails this week</span>
          <span className="chip mono muted push">$0.04</span>
        </div>
        <div className="pane-body">
          {/* An everyday errand, not code: the card above already shows an approval, so this window never repeats it. */}
          <div className="ububble h-msg">What do the school emails this week need from me?</div>
          <div className="turn">
            <AgentBot id="clerk" size={28} working />
            <div className="turn-body">
              <div className="turn-who">
                <strong>Inbox Clerk</strong>
                <span className="muted h-work">working…</span>
              </div>
              <div className="tool h-tool">
                <Glyph name="inbox" size={13} weight={1.5} />
                Mail<span className="fg">school · this week</span>
                <span className="push">6 emails</span>
              </div>
              <div className="tool h-card">
                <Glyph name="file" size={13} weight={1.5} />
                Read<span className="fg">zoo-trip-form.pdf</span>
                <span className="push">2 pages</span>
              </div>
              <p className="h-r1">
                Two things: sign the zoo trip form by <strong>Thursday</strong>, and send £12 for Friday's bake sale.
              </p>
              <p className="h-r2 muted">Both are on your to-dos, and a reply to Ms. Hale is drafted.</p>
            </div>
          </div>
          <div className="pane-foot">
            <div className="composer">
              <Glyph name="attach" size={15} />
              <span className="grow">Describe a task or ask a question</span>
              <Glyph name="mic" size={15} />
              <span className="send">
                <Glyph name="send" size={13} weight={2.6} />
              </span>
            </div>
            <div className="composer-meta">
              <span>Mode: Ask permissions</span>
              <span>Folder: home</span>
              <span>Opus · high</span>
            </div>
          </div>
        </div>
      </div>

      <div className="island">
        <span className="itile">
          <Bot zumi size={22} />
        </span>
        <span className="itile">
          <AgentBot id="coder" size={22} working />
        </span>
        <span className="itile">
          <AgentBot id="ops" size={22} working />
        </span>
        <span className="itile">
          <AgentBot id="wordsmith" size={22} />
        </span>
      </div>
    </div>
  )
}

type Answer = 'waiting' | 'allow' | 'deny' | 'always'

const ANSWERED: Record<Exclude<Answer, 'waiting'>, string> = {
  allow: 'Allowed. Coder ran it: 3 failed, now 0 failed.',
  deny: 'Denied. Coder stops and asks you what to try instead.',
  always: 'Allowed for this chat. Coder runs the tests without asking again here.'
}

/**
 * The one thing only ZumiBot shows: an agent waiting on your yes. It leads the hero, readable in the first screen and
 * the prerendered HTML (it starts waiting, never mid-animation), and its buttons answer, so a visitor tries the core idea.
 */
function HeroAsk() {
  const [answer, setAnswer] = useState<Answer>('waiting')
  const waiting = answer === 'waiting'
  return (
    <div className={waiting ? 'hero-ask waiting' : 'hero-ask'} role="group" aria-labelledby="hero-ask-title">
      <div className="hero-ask-head">
        <AgentBot id="coder" size={26} working={waiting} />
        <p id="hero-ask-title">
          <strong>Coder</strong> wants to run a command
        </p>
        <span className="hero-ask-tag">{waiting ? 'Waiting for you' : 'Answered'}</span>
      </div>
      <pre className="hero-ask-cmd">npm test -- cart</pre>
      <p className="hero-ask-why">To check the cart after the refactor. It reads files and changes nothing.</p>
      {waiting ? (
        <div className="hero-ask-btns">
          <button type="button" className="btn pri" onClick={() => setAnswer('allow')}>
            Allow
          </button>
          <button type="button" className="btn" onClick={() => setAnswer('deny')}>
            Deny
          </button>
          <button type="button" className="btn dashed" onClick={() => setAnswer('always')}>
            Always for this chat
          </button>
        </div>
      ) : (
        <div className="hero-ask-done" role="status">
          <Glyph name={answer === 'deny' ? 'close' : 'check'} size={18} weight={2.4} />
          <span>{ANSWERED[answer]}</span>
          <button type="button" className="hero-ask-again" onClick={() => setAnswer('waiting')}>
            Try again
          </button>
        </div>
      )}
      <p className="hero-ask-note">Try it. In ZumiBot, nothing risky runs until you answer a card like this.</p>
    </div>
  )
}

/**
 * The hero's action in its working form: the visitor's own build downloads from here (the system is detected after the first
 * render, so the prerendered page starts on the neutral "Download" link); a phone, which has no app, is sent to the server
 * install; with no release yet, to the docs. Never no action at all.
 */
function HeroAction({
  release,
  pick,
  visitor
}: {
  release: { version: string; date: string } | null
  pick: Pick | null
  visitor: Visitor
}) {
  if (!release)
    return (
      <div className="hero-cta">
        <a className="btn pri big" href={DOCS_URL}>
          Read the docs
        </a>
      </div>
    )
  // No app-store app (a server opens in the phone's browser and goes on the home screen, as Everywhere says): the easy route is the desktop app on the visitor's computer; a server they open from the phone is the other.
  if (visitor === 'mobile')
    return (
      <div className="hero-cta">
        <a className="btn pri big" href="#download">
          Get it on your computer
        </a>
        <a className="hero-more" href="#server">
          Or run it on a server
        </a>
        <span className="hero-more muted hero-phone-note">
          No app-store app: add your own server to your phone's home screen, or use the desktop app on your computer.
        </span>
      </div>
    )
  return (
    <div className="hero-cta">
      {pick ? (
        <a className="btn pri big" href={pick.main.href} download rel="nofollow">
          <Glyph name="download" size={17} weight={2.2} />
          Download for {PLATFORM_NAME[pick.main.platform]}
          <span className="dl-meta">
            .{pick.main.kind} · {formatSize(pick.main.size)}
          </span>
        </a>
      ) : (
        <a className="btn pri big" href="#download">
          <Glyph name="download" size={17} weight={2.2} />
          Download
        </a>
      )}
      <a className="hero-more" href={pick ? '#download' : '#server'}>
        {pick ? 'Other systems' : 'Run it on a server'}
      </a>
    </div>
  )
}

export function Hero({
  cls,
  release,
  pick = null,
  visitor = 'unknown',
  paused = false,
  onPause
}: {
  cls: string
  release: { version: string; date: string } | null
  pick?: Pick | null
  visitor?: Visitor
  paused?: boolean
  onPause?: () => void
}) {
  return (
    <section data-scene="hero" className={`hero ${cls}`}>
      <div className="wrap stack-lg">
        <div className="hero-grid">
          <h1 className="hero-h1">Chat with your Claude Code agents, alone or together.</h1>
          <HeroAsk />
          <div className="hero-copy">
            <p className="lede">
              Talk to your agents one at a time or put a few in a room, then hand them schedules, workflows, your desktop and your browser.
              Every step stays in view, and nothing risky runs without your yes.
            </p>
            <HeroAction release={release} pick={pick} visitor={visitor} />
            <p className="hero-trust small-14 muted">
              Free and open source · runs on your computer or your own server
              {release && (
                <>
                  {' · '}
                  <a href={`${DOCS_URL}/server/changelog/`}>
                    v{release.version}
                    {release.date !== '' && `, ${release.date}`}
                  </a>
                </>
              )}
            </p>
            {/* Render both light and dark badges and toggle purely via CSS so prerendered HTML stays hydration-safe without reading matchMedia. */}
            <a className="ph-badge" href={PRODUCT_HUNT_BADGE_URL} target="_blank" rel="noopener noreferrer">
              <img
                className="ph-badge-light"
                src={PRODUCT_HUNT_BADGE_LIGHT}
                alt={PRODUCT_HUNT_BADGE_ALT}
                width={250}
                height={54}
                referrerPolicy="no-referrer"
              />
              <img
                className="ph-badge-dark"
                src={PRODUCT_HUNT_BADGE_DARK}
                alt={PRODUCT_HUNT_BADGE_ALT}
                width={250}
                height={54}
                referrerPolicy="no-referrer"
              />
            </a>
          </div>
        </div>
        <AppWindow />
        {onPause && (
          // The drawn windows loop for as long as the page is open; this stops every one of them (WCAG 2.2.2).
          <button type="button" className="motion-btn" aria-pressed={paused} onClick={onPause}>
            {paused ? 'Play animations' : 'Pause animations'}
          </button>
        )}
      </div>
    </section>
  )
}
