import { Bot } from './Bot.tsx'
import type { GalleryAgent, GalleryCard } from './gallery.ts'

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** "3 agents · 2 skills · 1 workflow": what the pack installs, leaving out what it has none of. */
export function countsLine(c: GalleryCard['counts']): string {
  return [
    plural(c.agents, 'agent'),
    c.skills && plural(c.skills, 'skill'),
    c.workflows && plural(c.workflows, 'workflow'),
    c.routines && plural(c.routines, 'routine')
  ]
    .filter(Boolean)
    .join(' · ')
}

function AgentIcon({ agent, size }: { agent: GalleryAgent; size: number }) {
  // The icon is decoration: the card's name and counts say what is inside.
  return <Bot shape={agent.shape} color={agent.color ?? undefined} size={size} />
}

/** One pack in the gallery grid; the whole card links to the pack's own page. Tags are text here, not links, so the card holds no nested link. */
export function PackCard({ card }: { card: GalleryCard }) {
  return (
    <a className="card pack-card" href={`/packs/${card.slug}`} data-testid="pack-card">
      <div className="pack-card-head">
        <span className="tile pack-main">
          <AgentIcon agent={card.main} size={28} />
        </span>
        <div className="pack-card-title">
          <h2 className="pack-name">{card.name}</h2>
          <span className="muted small-13">by @{card.author}</span>
        </div>
      </div>
      <p className="pack-desc small-14">{card.description}</p>
      <div className="pack-foot">
        {card.others.length > 0 && (
          <span className="pack-others" aria-hidden="true">
            {card.others.map((a) => (
              <AgentIcon key={a.name} agent={a} size={20} />
            ))}
          </span>
        )}
        <span className="muted small-13">{countsLine(card.counts)}</span>
      </div>
      <div className="row wrap-row gap-6">
        {card.tags.map((t) => (
          <span key={t} className="chip muted">
            {t}
          </span>
        ))}
      </div>
    </a>
  )
}
