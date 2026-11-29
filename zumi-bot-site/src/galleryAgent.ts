// Build side only: this is the one runtime importer of frontmatter (it pulls yaml), so gallery.ts must not import it.
import { COLOR_OPTIONS, ICON_OPTIONS, parseAgent, type BotShape } from '@zumibot/shared/frontmatter'
import type { GalleryAgent } from './gallery.ts'
import type { AgentColor } from './showcase.ts'

/** How an agent's bot looks on a card; a missing or unknown icon or color never fails the build. */
export function agentLook(name: string, agentText: string): GalleryAgent {
  const p = parseAgent(agentText)
  const icon = p.ok ? p.fields.icon : null
  const color = p.ok ? p.fields.color : null
  return {
    name,
    shape: (ICON_OPTIONS as readonly string[]).includes(icon ?? '') ? (icon as BotShape) : 'robot',
    color: (COLOR_OPTIONS as readonly string[]).includes(color ?? '') ? (color as AgentColor) : null
  }
}
