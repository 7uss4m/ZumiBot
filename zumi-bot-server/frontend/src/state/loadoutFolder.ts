// The folder last picked with Change… on a loadout view (Agent Studio's "What this agent loads" card, keyed by agent; Settings ›
// Claude Code, keyed by null), kept in this browser so the view reopens on it instead of falling back to the default.

const KEY = 'zumibot.loadoutFolder'
/** The Settings page's slot: no agent name can be empty. */
const PAGE = ''

type Picks = Record<string, string>

function read(): Picks {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
    const out: Picks = {}
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (typeof v === 'string' && v !== '') out[k] = v
    return out
  } catch {
    return {}
  }
}

/** The folder picked last for this agent (null = the Settings page), or null when none was. */
export function loadLoadoutFolder(agentName: string | null): string | null {
  const picks = read()
  const k = agentName ?? PAGE
  return Object.hasOwn(picks, k) ? picks[k] : null
}

export function saveLoadoutFolder(agentName: string | null, folder: string): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...read(), [agentName ?? PAGE]: folder }))
  } catch {
    // storage unavailable: the pick just isn't remembered
  }
}
