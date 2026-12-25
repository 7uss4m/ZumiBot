import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { LOCAL_TEXT, localAddress, type LocalStatus } from '@zumibot/shared/localModels'
import { writeFileAtomic } from '../fsutil'

export interface LocalConnection {
  address: string
  token: string | null
}
interface LocalFile {
  address: string | null
  token: string | null
}

/** local.json: the model server's address and its optional token. It can hold a secret, so it is written 0600. */
export class LocalStore {
  private readonly file: string
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly dataDir: string) {
    this.file = join(dataDir, 'local.json')
  }

  private run<T>(op: () => Promise<T>): Promise<T> {
    const next = this.queue.then(op, op)
    this.queue = next.catch(() => undefined)
    return next
  }

  // Read on every use, and the address checked again: one written into the file by hand must not send a chat off this machine.
  private async read(): Promise<LocalFile> {
    try {
      const raw = JSON.parse(await fs.readFile(this.file, 'utf8')) as Partial<LocalFile>
      const address = localAddress(raw.address)
      return { address, token: address !== null && typeof raw.token === 'string' && raw.token !== '' ? raw.token : null }
    } catch {
      return { address: null, token: null }
    }
  }

  private static status(f: LocalFile): LocalStatus {
    return { address: f.address, tokenSet: f.token !== null }
  }

  status(): Promise<LocalStatus> {
    return this.run(async () => LocalStore.status(await this.read()))
  }

  connection(): Promise<LocalConnection | null> {
    return this.run(async () => {
      const { address, token } = await this.read()
      return address === null ? null : { address, token }
    })
  }

  save(patch: { address?: string | null; token?: string | null }): Promise<LocalStatus> {
    return this.run(async () => {
      const before = await this.read()
      const next = { ...before }
      if (patch.address !== undefined) {
        next.address = patch.address === null ? null : localAddress(patch.address)
        if (patch.address !== null && next.address === null) throw new Error(LOCAL_TEXT.address)
        // The token was made for the server at the old address.
        if (next.address !== before.address) next.token = null
      }
      if (patch.token !== undefined) next.token = patch.token
      await fs.mkdir(this.dataDir, { recursive: true })
      await writeFileAtomic(this.file, JSON.stringify(next, null, 2), 0o600)
      return LocalStore.status(next)
    })
  }
}
