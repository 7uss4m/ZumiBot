import { createHash } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import type { Git } from '../git/git'

/** Fingerprints HEAD and dirty paths without reading file contents or ignored files. */
export async function treeMark(git: Git, cwd: string): Promise<string | null> {
  const repo = await git(['rev-parse', '--show-toplevel'], cwd, { allowExit: [128] })
  if (repo.code !== 0) return null
  const root = repo.stdout.trimEnd()
  const head = await git(['rev-parse', '--verify', 'HEAD'], root, { allowExit: [128] })
  const status = await git(['status', '--porcelain=v1', '-z', '--untracked-files=all'], root)
  const hash = createHash('sha256').update(head.stdout).update(status.stdout)
  const entries = status.stdout.split('\0')
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!
    if (!entry) continue
    const paths = [entry.slice(3)]
    // In -z format a rename's source is the next field, not an arrow-delimited name.
    if (/[RC]/.test(entry.slice(0, 2))) paths.push(entries[++i]!)
    for (const path of paths) {
      try {
        const stat = await lstat(join(root, path), { bigint: true })
        hash.update(JSON.stringify([path, String(stat.size), String(stat.mtimeNs)]))
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Tree mark unavailable')
        hash.update(JSON.stringify([path, null]))
      }
    }
  }
  return hash.digest('hex')
}
