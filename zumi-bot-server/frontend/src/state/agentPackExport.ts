// The export dialog's pure rules: the draft of what to share, the request and "Also adds" it gives, the key rows, and which preview answer may apply.
import { NAME_PATTERN } from '@zumibot/shared/frontmatter'
import { PACK_LIMITS, PACK_TEXT, type ExportPlan, type ExportPreview, type ExportRequest } from '@zumibot/shared/agentPack'
import { knownSentence } from '../net/agentPacks'

export interface ExportDraft {
  name: string
  description: string
  skills: Set<string>
  workflows: Set<string>
  routines: Set<string>
  /** Granted key names the exporter leaves out. */
  omitKeys: Set<string>
}

/** The dialog's start: the pack takes the agent's name and nothing is ticked. */
export function draftOf(plan: ExportPlan): ExportDraft {
  return { name: plan.agent, description: '', skills: new Set(), workflows: new Set(), routines: new Set(), omitKeys: new Set() }
}

const sorted = (s: Set<string>): string[] => [...s].sort()

export function exportRequestOf(agent: string, d: ExportDraft): ExportRequest {
  return {
    agent,
    name: d.name,
    description: d.description,
    skills: sorted(d.skills),
    workflows: sorted(d.workflows),
    routines: sorted(d.routines),
    omitKeys: sorted(d.omitKeys)
  }
}

const NAME_MAX = 100

export function exportNameError(name: string): string | null {
  if (name === '') return 'Give the pack a name.'
  if (name.length > NAME_MAX || !NAME_PATTERN.test(name))
    return 'A pack name may use only lowercase letters, numbers and single hyphens, up to 100 characters.'
  return null
}

export function descriptionError(text: string): string | null {
  return text.length > PACK_LIMITS.descriptionChars ? `A description may be at most ${PACK_LIMITS.descriptionChars} characters.` : null
}

/** What the ticked workflows and routines pull in beyond the main agent: the agents they name and the workflows they call. */
export function addsOf(plan: ExportPlan, d: ExportDraft): { agents: string[]; workflows: string[] } {
  const agents = new Set<string>()
  const workflows = new Set<string>()
  for (const w of plan.workflows) {
    if (!d.workflows.has(w.id)) continue
    for (const a of w.adds.agents) agents.add(a)
    for (const c of w.adds.workflows) workflows.add(c)
  }
  for (const r of plan.routines) {
    if (!d.routines.has(r.id)) continue
    for (const a of r.adds.agents) agents.add(a)
  }
  agents.delete(plan.agent)
  return { agents: sorted(agents), workflows: sorted(workflows) }
}

/** A copy of the set with the value added, or removed when it was there. */
export function toggled(set: Set<string>, value: string): Set<string> {
  const next = new Set(set)
  if (!next.delete(value)) next.add(value)
  return next
}

export interface KeyRow {
  env: string
  agents: string[]
  included: boolean
  /** A name the agent's own file refers to: it cannot be left out. */
  locked: boolean
}

/** The key names the importer will be asked for. Only a granted name can be left out; a referenced one is always in. */
export function keyRowsOf(keys: ExportPreview['keys'], omit: Set<string>): KeyRow[] {
  return keys.map((k) => ({
    env: k.env,
    agents: k.agents,
    locked: k.source === 'ref',
    included: k.source === 'ref' || !omit.has(k.env)
  }))
}

/** "Latest request wins": each request takes a ticket, and only the newest ticket may apply its answer. */
export function latestWins(): { next(): number; isCurrent(ticket: number): boolean; cancel(): void } {
  let latest = 0
  return {
    next: () => ++latest,
    isCurrent: (ticket) => ticket === latest,
    cancel: () => void ++latest
  }
}

/** The banner for a refused preview: the server's sentence when it is a known one, a fixed sentence otherwise. Null when the preview is fine. */
export function bannerOf(preview: Pick<ExportPreview, 'error'>): string | null {
  if (preview.error === null) return null
  return knownSentence(preview.error) ?? PACK_TEXT.exportFailed
}

/** The fixed sentences of the dialog's own failures. */
export const EXPORT_DIALOG_TEXT = {
  planFailed: 'The list of what this agent can share could not be loaded. Close this and try again.',
  previewFailed: 'What this pack contains could not be checked. Try again.'
} as const
