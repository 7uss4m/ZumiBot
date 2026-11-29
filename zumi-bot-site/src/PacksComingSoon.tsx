import { Bot } from './Bot.tsx'
import { GALLERY_TEXT } from './gallery.ts'
import { AGENTS, type AgentId } from './showcase.ts'
import { DOCS_URL } from './siteLinks.ts'

/** The user docs page about packs: what works in the app today, before the gallery opens. */
export const PACKS_DOCS_URL = `${DOCS_URL}/agents/agent-packs/`

// Made-up packs from the demo cast (showcase.ts), drawn like gallery cards: a picture of what is coming, never a real pack.
const PREVIEW: { name: string; agents: AgentId[]; line: string; tags: string[] }[] = [
  { name: 'dev-team', agents: ['planner', 'coder', 'reviewer'], line: '3 agents · 2 skills · 1 workflow', tags: ['coding', 'review'] },
  { name: 'inbox-helper', agents: ['clerk', 'wordsmith'], line: '2 agents · 1 routine', tags: ['personal', 'writing'] },
  { name: 'release-crew', agents: ['ops', 'coder'], line: '2 agents · 1 workflow', tags: ['ops', 'automation'] }
]

function PreviewCard({ pack, n }: { pack: (typeof PREVIEW)[number]; n: number }) {
  const [main, ...others] = pack.agents.map((id) => AGENTS[id])
  return (
    <div className={`card soon-card soon-card-${n}`}>
      <div className="pack-card-head">
        <span className="tile pack-main">
          <Bot shape={main.shape} color={main.color} size={28} />
        </span>
        <div className="pack-card-title">
          <span className="pack-name">{pack.name}</span>
          <span className="soon-bar w60" />
        </div>
      </div>
      <span className="soon-bar" />
      <span className="soon-bar w80" />
      <div className="pack-foot">
        <span className="pack-others">
          {others.map((a) => (
            <Bot key={a.name} shape={a.shape} color={a.color} size={20} />
          ))}
        </span>
        <span className="muted small-13">{pack.line}</span>
      </div>
      <div className="row wrap-row gap-6">
        {pack.tags.map((t) => (
          <span key={t} className="chip muted">
            {t}
          </span>
        ))}
      </div>
    </div>
  )
}

const INSIDE: { agent: AgentId; title: string; text: string }[] = [
  {
    agent: 'planner',
    title: 'Agents',
    text: 'The agent with its tools, commands and instructions, plus every agent its automations hand work to.'
  },
  {
    agent: 'reviewer',
    title: 'Skills',
    text: 'The skill folders it relies on, file by file, with any script that runs as a program clearly marked.'
  },
  {
    agent: 'ops',
    title: 'Workflows and routines',
    text: 'The automations that make it useful. They arrive switched off, so nothing runs until you turn it on.'
  }
]

const REVIEW_FIRST = [
  'Hooks and MCP servers are listed with their exact commands before anything is written.',
  'Keys, folders and chats start at none: a pack gets nothing you do not pick for it.',
  'Your secrets stay home: an export leaves Vault values and plain keys behind.',
  'Gallery packs are checked for a valid format and obvious secrets. What a pack does is yours to judge in the review.'
]

export function PacksComingSoon() {
  return (
    <>
      <section className="packs-hero soon-hero" aria-labelledby="packs-h">
        <div className="wrap split">
          <div className="txt">
            <span className="packs-soon">{GALLERY_TEXT.comingSoon}</span>
            <h1 className="packs-h1" id="packs-h">
              Agent packs
            </h1>
            <p className="lede">
              Ready-made agents with their skills, workflows and routines, shared by people who use ZumiBot. Find one that fits, download
              it, and have it working in a minute. You review everything before it installs.
            </p>
            <div className="soon-cta">
              <a className="btn pri h34" href={PACKS_DOCS_URL}>
                How packs work
              </a>
              <a className="hero-more" href="/#download">
                Get ZumiBot
              </a>
            </div>
          </div>
          {/* A drawing of the gallery to come; the text above says everything it shows. */}
          <div className="soon-art" aria-hidden="true">
            {PREVIEW.map((p, i) => (
              <PreviewCard key={p.name} pack={p} n={i + 1} />
            ))}
          </div>
        </div>
      </section>

      <section className="scene" aria-labelledby="inside-h">
        <div className="wrap col-20">
          <div className="col-10">
            <p className="lbl">Inside a pack</p>
            <h2 className="packs-h2" id="inside-h">
              One file, a whole setup.
            </h2>
          </div>
          <div className="soon-grid">
            {INSIDE.map((f) => (
              <div key={f.title} className="card soon-feature">
                <span className="tile pack-main">
                  <Bot shape={AGENTS[f.agent].shape} color={AGENTS[f.agent].color} size={28} />
                </span>
                <h3 className="pack-name">{f.title}</h3>
                <p className="small-14 muted">{f.text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="scene band" aria-labelledby="review-h">
        <div className="wrap split">
          <div className="txt">
            <p className="lbl">Review first</p>
            <h2 className="packs-h2" id="review-h">
              Your machine, your call.
            </h2>
          </div>
          <div className="txt">
            <ul className="facts">
              {REVIEW_FIRST.map((t) => (
                <li key={t}>{t}</li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section className="scene" aria-labelledby="today-h">
        <div className="wrap col-16">
          <p className="lbl">Until then</p>
          <h2 className="packs-h2" id="today-h">
            Packs already work in ZumiBot.
          </h2>
          <p className="lede">
            Export an agent from Agent Studio with More → Export pack…, send the file to a teammate, and they bring it in with New → Import
            agent pack…, with the same review.
          </p>
          <div className="soon-cta">
            <a className="btn h34" href={PACKS_DOCS_URL}>
              Read the guide
            </a>
          </div>
        </div>
      </section>
    </>
  )
}
