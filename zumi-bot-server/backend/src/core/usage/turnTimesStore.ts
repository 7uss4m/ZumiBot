import { readFile, mkdir, writeFile, rename } from 'node:fs/promises'
import { dirname } from 'node:path'
import { keepTurnTimes, type TurnTimeRecord } from '@zumibot/shared/turnEta'

export class TurnTimesStore {
  private queue: Promise<unknown> = Promise.resolve()
  constructor(private readonly file: string) {}
  private async read(): Promise<TurnTimeRecord[]> {
    let text: string
    try {
      text = await readFile(this.file, 'utf8')
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw e
    }
    const rows: TurnTimeRecord[] = []
    for (const line of text.split('\n')) {
      try {
        const r = JSON.parse(line) as TurnTimeRecord
        if (
          typeof r.agent === 'string' &&
          Number.isFinite(r.at) &&
          Number.isFinite(r.ms) &&
          r.ms >= 0 &&
          Number.isFinite(r.chars) &&
          r.chars >= 0 &&
          typeof r.attach === 'boolean' &&
          Array.isArray(r.tools) &&
          r.tools.every((t) => typeof t === 'string')
        )
          rows.push(r)
      } catch {
        /* A crash may leave a partial last line. */
      }
    }
    return keepTurnTimes(rows)
  }
  async load(): Promise<TurnTimeRecord[]> {
    await this.queue
    return this.read()
  }
  private change(fn: (rows: TurnTimeRecord[]) => TurnTimeRecord[]): Promise<void> {
    const work = this.queue.then(async () => {
      const rows = keepTurnTimes(fn(await this.read()))
      await mkdir(dirname(this.file), { recursive: true })
      await writeFile(this.file + '.tmp', rows.map((r) => JSON.stringify(r)).join('\n') + '\n')
      await rename(this.file + '.tmp', this.file)
    })
    this.queue = work.catch(() => {})
    return work
  }
  append(r: TurnTimeRecord): Promise<void> {
    return this.change((rows) => [...rows, r])
  }
  renameAgent(from: string, to: string): Promise<void> {
    return this.change((rows) => rows.map((r) => (r.agent === from ? { ...r, agent: to } : r)))
  }
}
