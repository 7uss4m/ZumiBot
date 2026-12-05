import { promises as fs } from 'node:fs'
import { writeFileAtomic } from '../fsutil'

// The per-machine terminals switch (<data>/terminals.json, 0600). Its own file and never synced or backed up: turning
// terminals off on the VPS must not end the shells on the PC. Missing or unreadable means on.
export class TerminalSwitch {
  private on = true

  constructor(private readonly file: string) {}

  async load(): Promise<void> {
    try {
      const v: unknown = JSON.parse(await fs.readFile(this.file, 'utf8'))
      const enabled = v && typeof v === 'object' ? (v as { enabled?: unknown }).enabled : undefined
      this.on = typeof enabled === 'boolean' ? enabled : true
    } catch {
      this.on = true
    }
  }

  enabled(): boolean {
    return this.on
  }

  async set(on: boolean): Promise<void> {
    await writeFileAtomic(this.file, JSON.stringify({ enabled: on }) + '\n', 0o600)
    this.on = on
  }
}
