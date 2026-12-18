// Network retries and readable errors for the Mem0 bridge (mem0Bridge.ts). A Mem0 server reached through a VPN and a
// Cloudflare tunnel drops or stalls some connections; Node's fetch then throws a bare `TypeError: fetch failed`.

/** Waits before the 2nd and 3rd try. */
export const MEM0_RETRY_DELAYS_MS = [500, 1500] as const

// Errors where the connection never opened, so the request never reached the server: safe to send again, even a write.
const NOT_CONNECTED = new Set([
  'UND_ERR_CONNECT_TIMEOUT',
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH'
])

/** The `code` of a fetch failure's cause (undici puts the socket error there), if any. */
export function failureCode(err: unknown): string | null {
  const cause = (err as { cause?: { code?: unknown } } | null)?.cause
  return typeof cause?.code === 'string' ? cause.code : null
}

const isNetworkFailure = (err: unknown): boolean => err instanceof TypeError && (err as { cause?: unknown }).cause !== undefined

/**
 * Whether a failed request may be sent again. Reads (`idempotent`) retry any network failure; writes only one where the
 * connection never opened, so a memory is never saved twice. A timeout or abort of the caller's own signal never retries.
 */
export function retryable(err: unknown, idempotent: boolean): boolean {
  if (!isNetworkFailure(err)) return false
  if (idempotent) return true
  const code = failureCode(err)
  return code !== null && NOT_CONNECTED.has(code)
}

/** The error the agent sees: the cause's code and text instead of "fetch failed". Names no header or token. */
export function readableFailure(err: unknown): Error {
  if (!isNetworkFailure(err)) return err instanceof Error ? err : new Error('Mem0 request failed')
  const cause = (err as { cause?: unknown }).cause
  const code = failureCode(err)
  const text = cause instanceof Error && cause.message ? cause.message : ''
  return new Error(`Mem0 server unreachable${code ? ` (${code})` : ''}${text ? `: ${text}` : ''}`)
}

export interface Mem0FetchDeps {
  fetch: typeof fetch
  sleep?: (ms: number) => Promise<void>
}

const sleepMs = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** `fetch` with the retry rule above. GET and DELETE count as reads, and so does a POST the caller marks `idempotent`. */
export function mem0Fetch(d: Mem0FetchDeps) {
  const sleep = d.sleep ?? sleepMs
  return async (url: string, init: RequestInit & { idempotent?: boolean } = {}): Promise<Response> => {
    const { idempotent: marked, ...req } = init
    const method = (req.method ?? 'GET').toUpperCase()
    const idempotent = marked ?? (method === 'GET' || method === 'DELETE')
    for (let attempt = 0; ; attempt++) {
      try {
        return await d.fetch(url, req)
      } catch (err) {
        const delay = MEM0_RETRY_DELAYS_MS[attempt]
        if (delay === undefined || req.signal?.aborted || !retryable(err, idempotent)) throw readableFailure(err)
        await sleep(delay)
        if (req.signal?.aborted) throw readableFailure(err)
      }
    }
  }
}
