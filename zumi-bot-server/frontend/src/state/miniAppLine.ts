import type { MiniAppRefreshEvery, MiniAppTouch } from '@zumibot/shared/miniApps'

/** One line under a reply: what happened, and the app it names (the title opens it). */
export interface MiniAppLine {
  id: string
  label: string // before the title, e.g. "Created app:"
  title: string
  after: string // after the title; '' = nothing
}

const EVERY: Record<MiniAppRefreshEvery, string> = { '15m': 'every 15 minutes', '1h': 'every hour', '6h': 'every 6 hours', daily: 'daily' }

const count = (n: number, kind: string) => `${n} ${kind} app${n === 1 ? '' : 's'}`

/**
 * What a turn did to the pinned Mini-Apps, as the chat shows it under the reply: a summary chip (null when only one app
 * changed, since its line says it all) and one line per app. In a room each line names the member.
 */
export function miniAppLines(touch: MiniAppTouch | undefined, roomAgent: string | null): { chip: string | null; lines: MiniAppLine[] } {
  if (!touch) return { chip: null, lines: [] }
  const prefix = roomAgent === null ? '' : `${roomAgent}: `
  const lines: MiniAppLine[] = [
    ...touch.created.map((a) => ({ id: a.id, label: '▣ Created app:', title: a.title, after: '' })),
    ...touch.edited.map((a) => ({ id: a.id, label: '✎ Edited app:', title: a.title, after: '' })),
    ...touch.data.map((a) => ({ id: a.id, label: '↻ Updated data in', title: a.title, after: '' })),
    ...touch.refresh.map((a) => ({
      id: a.id,
      label: a.every === null ? '⏱ Turned off refresh for' : '⏱ Set refresh for',
      title: a.title,
      after: a.every === null ? '' : EVERY[a.every]
    }))
  ].map((l) => ({ ...l, label: prefix + l.label }))
  if (lines.length < 2) return { chip: null, lines }
  const parts = [
    touch.created.length > 0 ? count(touch.created.length, 'new') : null,
    touch.edited.length > 0 ? count(touch.edited.length, 'edited') : null,
    touch.data.length + touch.refresh.length > 0 ? count(touch.data.length + touch.refresh.length, 'updated') : null
  ].filter((p): p is string => p !== null)
  return { chip: `▣ ${parts.join(', ')}`, lines }
}
