import { promises as fs } from 'node:fs'
import { join } from 'node:path'

// Run ids are the server's own (uuids); this stays a plain name so a bad one can never reach another folder.
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/

/** Where a run's downloaded files live: `<data>/workflow-files/<runId>/`. Removed with the run (WorkflowStore pruning). */
export const runFilesDir = (dataDir: string, runId: string): string | null =>
  SAFE_ID.test(runId) ? join(dataDir, 'workflow-files', runId) : null

/** Copies finished browser downloads into the run's folder; a name taken gets a numeric prefix, so no file overwrites another. */
export async function copyRunFiles(
  dataDir: string,
  runId: string,
  files: { name: string; path: string }[]
): Promise<{ name: string; path: string }[]> {
  const dir = runFilesDir(dataDir, runId)
  if (!dir || files.length === 0) return []
  await fs.mkdir(dir, { recursive: true, mode: 0o700 })
  const out: { name: string; path: string }[] = []
  const taken = new Set(await fs.readdir(dir))
  for (const f of files) {
    let name = f.name
    for (let n = 2; taken.has(name); n++) name = `${n}-${f.name}`
    taken.add(name)
    const to = join(dir, name)
    await fs.copyFile(f.path, to)
    out.push({ name, path: to })
  }
  return out
}

/** Best effort: a folder that is already gone, or cannot be removed now, never stops the run store. */
export async function removeRunFiles(dataDir: string, runIds: string[]): Promise<void> {
  await Promise.all(
    runIds.map(async (id) => {
      const dir = runFilesDir(dataDir, id)
      if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
    })
  )
}
