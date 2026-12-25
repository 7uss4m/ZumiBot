import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ProofManifest } from '@zumibot/shared/proof'
import { writeFileAtomic } from '../fsutil'

const safeId = (id: string): boolean => /^[a-zA-Z0-9_-]+$/.test(id)
const fixedName = (name: string): boolean => /^(clip\.mp4|poster\.jpg|manifest\.json|step-[1-8]\.jpg)$/.test(name)

/** Owns this machine's private proof files; replacements become durable before older proofs go. */
export class ProofStore {
  private readonly root: string
  constructor(dataDir: string) {
    this.root = join(dataDir, 'proofs')
  }

  private async directory(...ids: string[]): Promise<string | null> {
    if (ids.some((id) => !safeId(id))) return null
    let path = this.root
    for (const id of ['', ...ids]) {
      if (id) path = join(path, id)
      const stat = await fs.lstat(path).catch(() => null)
      if (!stat?.isDirectory() || stat.isSymbolicLink()) return null
    }
    return path
  }

  async host(): Promise<string> {
    try {
      await fs.mkdir(this.root, { recursive: true, mode: 0o700 })
      if (!(await this.directory())) throw new Error('PROOF_STORE_INVALID')
      const path = join(this.root, 'host')
      try {
        await fs.writeFile(path, randomUUID(), { flag: 'wx', mode: 0o600 })
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw new Error('PROOF_HOST_FAILED')
      }
      const stat = await fs.lstat(path)
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('PROOF_STORE_INVALID')
      return await fs.readFile(path, 'utf8')
    } catch {
      throw new Error('PROOF_STORE_FAILED')
    }
  }

  async begin(todoId: string, proofId: string): Promise<string> {
    try {
      if (!safeId(todoId) || !safeId(proofId)) throw new Error('PROOF_STORE_INVALID')
      await this.host()
      const card = join(this.root, todoId)
      await fs.mkdir(card, { recursive: true, mode: 0o700 })
      if (!(await this.directory(todoId))) throw new Error('PROOF_STORE_INVALID')
      const folder = join(card, proofId)
      await fs.mkdir(folder, { mode: 0o700 })
      return folder
    } catch {
      throw new Error('PROOF_STORE_FAILED')
    }
  }

  async keep(todoId: string, proofId: string, manifest: ProofManifest): Promise<void> {
    try {
      const folder = await this.directory(todoId, proofId)
      if (!folder) throw new Error('PROOF_STORE_INVALID')
      const target = await fs.lstat(join(folder, 'manifest.json')).catch(() => null)
      if (target && (!target.isFile() || target.isSymbolicLink())) throw new Error('PROOF_STORE_INVALID')
      // The manifest is the commit point: a failed write leaves the previous proof playable.
      await writeFileAtomic(join(folder, 'manifest.json'), JSON.stringify(manifest), 0o600)
      const card = (await this.directory(todoId))!
      for (const name of await fs.readdir(card)) {
        if (name !== proofId) await fs.rm(join(card, name), { recursive: true, force: true })
      }
    } catch {
      throw new Error('PROOF_STORE_FAILED')
    }
  }

  async drop(todoId: string, proofId?: string): Promise<void> {
    try {
      const path = await this.directory(todoId, ...(proofId === undefined ? [] : [proofId]))
      if (path) await fs.rm(path, { recursive: true, force: true })
    } catch {
      throw new Error('PROOF_STORE_FAILED')
    }
  }

  async file(todoId: string, proofId: string, name: string): Promise<string | null> {
    try {
      if (!fixedName(name)) return null
      const folder = await this.directory(todoId, proofId)
      if (!folder) return null
      const path = join(folder, name)
      const stat = await fs.lstat(path).catch(() => null)
      return stat?.isFile() && !stat.isSymbolicLink() ? path : null
    } catch {
      throw new Error('PROOF_STORE_FAILED')
    }
  }

  async sweep(keep: ReadonlyMap<string, string>): Promise<void> {
    try {
      if (!(await this.directory())) return
      for (const card of await fs.readdir(this.root, { withFileTypes: true })) {
        if (card.name === 'host') continue
        const id = keep.get(card.name)
        const folder = await this.directory(card.name)
        if (!folder) continue
        if (!id || !(await this.file(card.name, id, 'manifest.json'))) {
          await this.drop(card.name)
          continue
        }
        for (const proof of await fs.readdir(folder)) {
          if (proof !== id) await fs.rm(join(folder, proof), { recursive: true, force: true })
        }
      }
    } catch {
      throw new Error('PROOF_STORE_FAILED')
    }
  }
}
