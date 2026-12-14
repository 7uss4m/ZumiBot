/** Builds the self-contained document a shared Mini-App runs in (same sandbox shell as the in-app frame). */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { transform, type Transform } from 'sucrase'
import { buildMiniAppSrcDoc } from '@zumibot/shared/miniAppSandbox'
import type { MiniAppFormat } from '@zumibot/shared/miniApps'
import type { MiniAppShareTheme } from '@zumibot/shared/miniAppShare'

export type ShareDocResult = { ok: true; html: string } | { ok: false; error: string }

const msg = (err: unknown): string => (err instanceof Error && err.message ? err.message : String(err) || 'Could not build the app')
const RUNTIME_MISSING = 'Mini-App React runtime is missing from this build'

/** Same sucrase options as the frontend's compileMiniAppJsx. */
function compile(code: string, format: 'jsx' | 'tsx'): string {
  const transforms: Transform[] = format === 'tsx' ? ['jsx', 'typescript', 'imports'] : ['jsx', 'imports']
  return transform(code, { transforms, jsxRuntime: 'automatic', production: true }).code
}

/** Reads dist/web/miniapp-react.js once; a failed read is retried on the next call. */
export function reactRuntimeReader(webDir: string): () => Promise<string> {
  let cached: Promise<string> | null = null
  return () => {
    if (!cached) {
      cached = readFile(join(webDir, 'miniapp-react.js'), 'utf8').catch((err: unknown) => {
        cached = null
        throw err
      })
    }
    return cached
  }
}

export async function buildShareDoc(
  app: { format: MiniAppFormat; code: string },
  theme: MiniAppShareTheme,
  o: { reactRuntime(): Promise<string>; nonce: string }
): Promise<ShareDocResult> {
  try {
    if (app.format === 'html') {
      return {
        ok: true,
        html: buildMiniAppSrcDoc({ format: 'html', code: app.code, nonce: o.nonce, tokens: theme.tokens, dark: theme.dark })
      }
    }
    const compiled = compile(app.code, app.format)
    // A fixed text: a read error names a path on this machine.
    const reactRuntimeSource = await o.reactRuntime().catch(() => {
      throw new Error(RUNTIME_MISSING)
    })
    return {
      ok: true,
      html: buildMiniAppSrcDoc({
        format: app.format,
        code: compiled,
        nonce: o.nonce,
        reactRuntimeSource,
        tokens: theme.tokens,
        dark: theme.dark
      })
    }
  } catch (err) {
    return { ok: false, error: msg(err) }
  }
}
