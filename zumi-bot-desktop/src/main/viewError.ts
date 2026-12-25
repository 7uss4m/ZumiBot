import { dataInUse } from './localServer'

/**
 * What a server view's error page says: a plain cause and the one thing to try, with the raw technical text kept for a
 * folded "Details" section. Chromium's net error names (ERR_NAME_NOT_RESOLVED…) mean nothing to most people.
 */
export type ViewErrorKind = 'address' | 'refused' | 'timeout' | 'offline' | 'certificate' | 'port' | 'inUse' | 'local' | 'crashed' | 'other'

export interface ViewError {
  kind: ViewErrorKind
  title: string
  message: string
  detail: string // the raw text, for the Details section and a bug report
  port: number | null // set for 'port': the page offers another one
}

/** What the error page reads: the error and, while one is planned, when the next automatic try starts (epoch ms). */
export interface ErrorPageInfo extends ViewError {
  retryAt: number | null
  address: string | null // a hosted server's address, so the page can offer to correct it; null for the Local server
}

// The guide pages the shell's own pages link to (pages:help, sync:help). The page names a topic, never a URL.
export const HELP_URLS = {
  connect: 'https://docs.zumibot.run/desktop/local-vs-server/',
  troubleshoot: 'https://docs.zumibot.run/server/troubleshooting/',
  sync: 'https://docs.zumibot.run/desktop/sync/'
} as const
export const helpUrl = (topic: unknown): string | null =>
  typeof topic === 'string' && Object.hasOwn(HELP_URLS, topic) ? HELP_URLS[topic as keyof typeof HELP_URLS] : null

const hostOf = (origin: string): string => {
  try {
    return new URL(origin).host || origin
  } catch {
    return origin
  }
}

const has = (description: string, ...codes: string[]): boolean => codes.some((c) => description.includes(c))

/** A page load that failed (Chromium's did-fail-load): its description is a net error name such as ERR_CONNECTION_REFUSED. */
export function loadFailure(origin: string, description: string): ViewError {
  const host = hostOf(origin)
  const detail = `Could not reach ${origin}.\n${description}`
  const e = (kind: ViewErrorKind, title: string, message: string): ViewError => ({ kind, title, message, detail, port: null })
  if (has(description, 'ERR_INTERNET_DISCONNECTED', 'ERR_NETWORK_CHANGED', 'ERR_NETWORK_IO_SUSPENDED'))
    return e('offline', "You're offline", "This computer isn't connected to the internet. ZumiBot tries again by itself.")
  if (has(description, 'ERR_NAME_NOT_RESOLVED', 'ERR_NAME_RESOLUTION_FAILED'))
    return e(
      'address',
      "Can't find this server",
      `No server has the address ${host}. Check it for typos, or check that the name points to your server.`
    )
  if (has(description, 'ERR_CERT_', 'ERR_SSL_', 'ERR_BAD_SSL'))
    return e(
      'certificate',
      "The server's certificate isn't trusted",
      `${host} sent a security certificate this computer doesn't trust, so ZumiBot didn't connect. Check the server's HTTPS setup.`
    )
  if (has(description, 'ERR_CONNECTION_TIMED_OUT', 'ERR_TIMED_OUT', 'ERR_ADDRESS_UNREACHABLE'))
    return e('timeout', "The server didn't answer", `${host} didn't answer in time. It may be off or asleep, or a firewall may block it.`)
  if (has(description, 'ERR_CONNECTION_REFUSED', 'ERR_CONNECTION_RESET', 'ERR_CONNECTION_CLOSED', 'ERR_EMPTY_RESPONSE'))
    return e(
      'refused',
      "The server isn't answering",
      `${host} is there, but ZumiBot isn't running on it. Start it on the server, then try again.`
    )
  return e('other', "Can't reach the server", `ZumiBot couldn't open ${host}.`)
}

/** The server on this computer did not start, or stopped. `portBusy` when its stderr said EADDRINUSE. */
export function localFailure(detail: string, port: number, portBusy: boolean): ViewError {
  if (portBusy)
    return {
      kind: 'port',
      title: `Port ${port} is already in use`,
      message: `Another program on this computer uses port ${port}, so ZumiBot's server can't start there. Pick another port.`,
      detail,
      port
    }
  if (dataInUse(detail)) {
    const tried = detail.includes('could not be stopped')
    return {
      kind: 'inUse',
      title: tried ? "The other server couldn't be stopped" : 'ZumiBot is already running on this computer',
      message: tried
        ? 'Another ZumiBot server still uses your chats. Details says why it could not be stopped.'
        : 'Another ZumiBot server uses your chats, and only one can at a time. You can stop it and start again here. Replies still running on it will be cut off.',
      detail,
      port: null
    }
  }
  return {
    kind: 'local',
    title: "The server on this computer didn't start",
    message: 'ZumiBot tries again by itself. Details may say why.',
    detail,
    port: null
  }
}

/** The page's renderer went away (render-process-gone). */
export const pageGone = (reason: string): ViewError => ({
  kind: 'crashed',
  title: 'The page stopped',
  message: 'The ZumiBot page stopped unexpectedly. Try again to reload it.',
  detail: `The page stopped unexpectedly (${reason}).`,
  port: null
})
