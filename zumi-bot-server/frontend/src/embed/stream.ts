const BASE_MS = 1000
const MAX_MS = 30_000

/** The wait before reconnect try `attempt` (0 first): 1 s doubling to 30 s, plus or minus 20% so a restart does not bring every widget back at once. */
export function nextDelay(attempt: number, random: () => number = Math.random): number {
  const n = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0
  const base = Math.min(BASE_MS * 2 ** Math.min(n, 30), MAX_MS)
  return Math.round(base * (0.8 + 0.4 * random()))
}

/** Consecutive failed connection tries (the stream, or a whole series of message retries) after which the widget stops for good. */
export const GIVE_UP_AFTER = 8
/** A stream that stayed open this long has had at least one keep-alive ping from the server (25 s): it was healthy. */
export const STABLE_MS = 30_000

/**
 * A key that was revoked, or an origin taken off its list, answers 404 without CORS headers: the browser hides the status and the
 * widget only sees a network error. So a run of failures is the signal to stop, not a retry every 30 s forever.
 */
export const shouldGiveUp = (failures: number): boolean => failures >= GIVE_UP_AFTER

/** The most one line, or the data of one event, may hold: a server that never ends a line must not grow the page's memory. */
export const SSE_MAX_CHARS = 1_048_576

export interface SseEvent {
  event: string
  data: string
}

/**
 * Feeds text chunks (split anywhere) and calls `onEvent` once per finished event. A fetch stream, not EventSource: EventSource
 * hides the status code, and the widget must stop for good on a 404.
 */
export function sseParser(onEvent: (e: SseEvent) => void): (chunk: string) => void {
  let buf = ''
  let event = ''
  let data: string[] = []
  let dataSize = 0
  const line = (l: string): void => {
    if (l === '') {
      if (data.length > 0) onEvent({ event: event || 'message', data: data.join('\n') })
      event = ''
      data = []
      dataSize = 0
      return
    }
    if (l.startsWith(':')) return
    const i = l.indexOf(':')
    const field = i < 0 ? l : l.slice(0, i)
    let value = i < 0 ? '' : l.slice(i + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'event') event = value
    else if (field === 'data') {
      dataSize += value.length + 1
      if (dataSize > SSE_MAX_CHARS) throw new Error('SSE event too large')
      data.push(value)
    }
  }
  return (chunk) => {
    buf += chunk
    let at: number
    while ((at = buf.search(/\r\n|\n|\r/)) >= 0) {
      // A lone CR at the very end may be half of a CRLF: wait for the next chunk.
      if (buf[at] === '\r' && at === buf.length - 1) break
      const len = buf.startsWith('\r\n', at) ? 2 : 1
      line(buf.slice(0, at))
      buf = buf.slice(at + len)
    }
    // What is left is one unfinished line.
    if (buf.length > SSE_MAX_CHARS) throw new Error('SSE line too large')
  }
}
