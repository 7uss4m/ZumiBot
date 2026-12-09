import type { Transform } from 'sucrase'

export type MiniAppCompileResult = { ok: true; compiled: string } | { ok: false; error: string }

let cachedRuntime: string | null = null
let pendingRuntime: Promise<string> | null = null

/** Lazy-loads Sucrase and compiles JSX/TSX Mini-App source into production CommonJS runnable inside the sandbox. */
export async function compileMiniAppJsx(code: string, format: 'jsx' | 'tsx'): Promise<MiniAppCompileResult> {
  try {
    const { transform } = await import('sucrase')
    const transforms: Transform[] = format === 'tsx' ? ['jsx', 'typescript', 'imports'] : ['jsx', 'imports']
    const result = transform(code, {
      transforms,
      jsxRuntime: 'automatic',
      production: true
    })
    return { ok: true, compiled: result.code }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** Fetches the offline React sandbox bundle once with session credentials and caches it in memory. */
export function loadReactRuntime(): Promise<string> {
  if (cachedRuntime !== null) return Promise.resolve(cachedRuntime)
  if (!pendingRuntime) {
    pendingRuntime = fetch('/miniapp-react.js', { credentials: 'same-origin' })
      .then(async (res) => {
        if (!res.ok) throw new Error(`Failed to load React runtime (HTTP ${res.status})`)
        const source = await res.text()
        cachedRuntime = source
        return source
      })
      .catch((err: unknown) => {
        pendingRuntime = null
        throw err
      })
  }
  return pendingRuntime
}
