import { lstat, mkdir, readdir, readFile, writeFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { ChatItem, ChatMeta } from '@zumibot/shared/types'
import { hiddenItems, type Versions } from '../chat/versions'
import { projectDirName } from '../isolation/containerRunner'
import { randomUUID } from 'node:crypto'
import { safeRelPath } from '../backup/backupScope'

const ID = /^[A-Za-z0-9-]+$/

export function sessionIdsOf(meta: ChatMeta, items: ChatItem[], versions: Versions): string[] {
  const ids = new Set<string>()
  const add = (id: string | null | undefined) => {
    if (id && ID.test(id)) ids.add(id)
  }
  if (!meta.sessionEngine) add(meta.sessionId)
  for (const item of [...items, ...hiddenItems(versions)]) {
    for (const point of [item.end, 'cut' in item ? item.cut : undefined, item.sent]) {
      if (point && !point.engine) add(point.session)
    }
  }
  return [...ids]
}

export async function findSessions(claudeDir: string, ids: string[], cwd: string): Promise<Map<string, string>> {
  const projects = join(claudeDir, 'projects')
  const found = new Map<string, string>()
  const times = new Map<string, number>()
  const names = await readdir(projects).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return []
    throw e
  })
  // Prefer the current project when timestamps tie.
  names.sort((a, b) => Number(b === projectDirName(cwd)) - Number(a === projectDirName(cwd)))
  for (const name of names) {
    const dir = join(projects, name)
    if (!(await lstat(dir)).isDirectory()) continue
    for (const id of ids.filter((id) => ID.test(id))) {
      const file = join(dir, `${id}.jsonl`)
      const st = await lstat(file).catch((e: NodeJS.ErrnoException) => {
        if (e.code === 'ENOENT') return null
        throw e
      })
      if (!st?.isFile() || st.mtimeMs <= (times.get(id) ?? -Infinity)) continue
      times.set(id, st.mtimeMs)
      found.set(id, file)
    }
  }
  return found
}

export async function installSessions(stage: string, claudeDir: string, cwd: string): Promise<void> {
  const source = join(stage, 'sessions')
  const target = join(claudeDir, 'projects', projectDirName(cwd))
  const walk = async (from: string, to: string): Promise<void> => {
    const st = await lstat(from)
    if (st.isDirectory()) {
      await mkdir(to, { recursive: true, mode: 0o700 })
      if (!(await lstat(to)).isDirectory()) throw new Error('Invalid session folder')
      for (const name of await readdir(from)) {
        if (!safeRelPath(name)) throw new Error('Invalid session name')
        await walk(join(from, name), join(to, name))
      }
    } else if (st.isFile()) {
      const tmp = `${to}.${randomUUID()}.tmp`
      try {
        await writeFile(tmp, await readFile(from), { flag: 'wx', mode: 0o600 })
        await rename(tmp, to)
      } finally {
        await rm(tmp, { force: true })
      }
    } else throw new Error('Invalid session file')
  }
  const names = await readdir(source).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return []
    throw e
  })
  await mkdir(target, { recursive: true, mode: 0o700 })
  if (!(await lstat(target)).isDirectory()) throw new Error('Invalid session folder')
  for (const name of names) {
    if (!ID.test(name.replace(/\.jsonl$/, ''))) throw new Error('Invalid session name')
    await walk(join(source, name), join(target, name))
  }
}
