import { stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { sendJson } from './headers'
import { sendFile } from './media'

export interface ProofSource {
  /** Null for anything but a fixed name in an existing proof (`ProofStore.file`). */
  file(todoId: string, proofId: string, name: string): Promise<string | null>
}
export interface ProofPath {
  todoId: string
  proofId: string
  name: string
}

const PATH_RE = /^\/api\/proofs\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)\/(clip\.mp4|poster\.jpg|manifest\.json|step-[1-8]\.jpg)$/
const TYPES: Record<string, string> = { mp4: 'video/mp4', jpg: 'image/jpeg', json: 'application/json; charset=utf-8' }

export function parseProofPath(pathname: string): ProofPath | null {
  const m = PATH_RE.exec(pathname)
  return m ? { todoId: m[1]!, proofId: m[2]!, name: m[3]! } : null
}

/** A proof's file, with range requests for the player. A proof's files never change once its card shows them. */
export async function serveProof(req: IncomingMessage, res: ServerResponse, src: ProofSource, p: ProofPath): Promise<void> {
  const file = await src.file(p.todoId, p.proofId, p.name).catch(() => null)
  const size = file ? await stat(file).then((s) => s.size, () => null) : null // prettier-ignore
  if (file === null || size === null) return sendJson(res, 404, { error: 'Not found' })
  sendFile(
    req,
    res,
    { file, size },
    {
      'Content-Type': TYPES[p.name.slice(p.name.lastIndexOf('.') + 1)]!,
      'X-Content-Type-Options': 'nosniff',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, max-age=3600'
    }
  )
}
