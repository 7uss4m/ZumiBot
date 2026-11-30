import { Glyph, type GlyphName } from '../Glyph.tsx'
import { DOCS_URL } from '../siteLinks.ts'

const MORE: readonly { glyph: GlyphName; title: string; text: string; href: string }[] = [
  {
    glyph: 'agents',
    title: 'Agent Studio',
    text: 'Give each agent a face, a model, its own tools and a spending limit, in a form or as plain text.',
    href: `${DOCS_URL}/agents/agent-studio/`
  },
  {
    glyph: 'search',
    title: 'Hands on the computer',
    text: 'Let an agent use a browser or your desktop, one approved step at a time.',
    href: `${DOCS_URL}/computer/computer-use/`
  },
  {
    glyph: 'todos',
    title: 'A shared task board',
    text: 'To-dos every agent can see, and cards several agents can try at once.',
    href: `${DOCS_URL}/projects/todos-and-board/`
  },
  {
    glyph: 'mic',
    title: 'Talk to them',
    text: 'Speak a request from anywhere on your desktop, and hear the answer.',
    href: `${DOCS_URL}/voice/voice-requests/`
  }
]

/**
 * The depth under the main story, in one band instead of four scenes: a power user sees it is there, an everyday user is
 * not asked to read it. Not a scene (no data-scene), so the header cast keeps following the scene before it.
 */
export function UnderneathBand() {
  return (
    <section id="underneath" className="scene">
      <div className="wrap more-wrap">
        <div className="txt">
          <p className="lbl">Underneath</p>
          <h2 className="h2">More when you want it.</h2>
        </div>
        <ul className="more-grid">
          {MORE.map((m) => (
            <li key={m.title}>
              <a className="more-card" href={m.href}>
                <span className="tile">
                  <Glyph name={m.glyph} size={18} />
                </span>
                <span className="more-title">{m.title}</span>
                <span className="muted">{m.text}</span>
              </a>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
