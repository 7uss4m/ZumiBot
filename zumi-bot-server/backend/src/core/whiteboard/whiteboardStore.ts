import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { emptyBoard, mergeBoards, parseBoard, WB_JSON_MAX, type Board } from '@zumibot/shared/whiteboard'
import { writeFileAtomic } from '../fsutil'

const SAFE_CHAT_ID = /^[A-Za-z0-9_-]{1,128}$/

/** Its message reaches the client as is. */
export class WhiteboardError extends Error {}

function checkChatId(chatId: string): string {
  if (!SAFE_CHAT_ID.test(chatId)) throw new WhiteboardError('Invalid chat id.')
  return chatId
}

function checkedJson(v: unknown, label: string): string {
  let raw: string
  try {
    raw = JSON.stringify(v)
  } catch {
    throw new WhiteboardError(`Invalid ${label}.`)
  }
  if (typeof raw !== 'string') throw new WhiteboardError(`Invalid ${label}.`)
  if (raw.length > WB_JSON_MAX) throw new WhiteboardError('Whiteboard is too big.')
  return raw
}

/**
 * Per-chat whiteboard files at `<dir>/<chatId>.json` (mode 0600, atomic writes). One queue serializes every read,
 * write and delete so concurrent saves or applies never clobber each other.
 */
export class WhiteboardStore {
  private tail: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly dir: string,
    private readonly now: () => number = Date.now
  ) {}

  async get(chatId: string): Promise<Board> {
    const id = checkChatId(chatId)
    return this.queued(() => this.load(id))
  }

  async save(chatId: string, board: unknown, by = 'user'): Promise<Board> {
    const id = checkChatId(chatId)
    return this.queued(async () => {
      checkedJson(board, 'whiteboard')
      const at = this.now()
      const parsed = parseBoard(board, by, at)
      if (!parsed) throw new WhiteboardError('Invalid whiteboard.')
      const next: Board = { ...parsed, updatedAt: at }
      const text = checkedJson(next, 'whiteboard')
      await this.write(id, text)
      return structuredClone(next)
    })
  }

  async apply(chatId: string, board: unknown, by: string): Promise<Board> {
    const id = checkChatId(chatId)
    return this.queued(async () => {
      checkedJson(board, 'whiteboard')
      const incoming = parseBoard(board, by)
      if (!incoming) throw new WhiteboardError('Invalid whiteboard.')
      const current = await this.load(id)
      const merged = mergeBoards(current, incoming, by, this.now(), board)
      const text = checkedJson(merged, 'whiteboard')
      await this.write(id, text)
      return structuredClone(merged)
    })
  }

  async remove(chatId: string): Promise<void> {
    const id = checkChatId(chatId)
    return this.queued(async () => {
      await fs.rm(this.fileOf(id), { force: true })
    })
  }

  private fileOf(id: string): string {
    return join(this.dir, `${id}.json`)
  }

  private async write(id: string, text: string): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 })
    await writeFileAtomic(this.fileOf(id), text, 0o600)
  }

  /** ENOENT: empty board. Corrupt JSON or wrong shape is moved aside so a save never silently discards it. */
  private async load(id: string): Promise<Board> {
    const path = this.fileOf(id)
    let raw: string
    try {
      raw = await fs.readFile(path, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      return emptyBoard()
    }
    let parsed: Board | null = null
    try {
      parsed = parseBoard(JSON.parse(raw))
    } catch {
      parsed = null
    }
    if (parsed === null) {
      const aside = `${path}.corrupt-${this.now()}`
      await fs.rename(path, aside)
      await fs.chmod(aside, 0o600).catch(() => undefined)
      console.error('whiteboard file is not valid: moved aside')
      return emptyBoard()
    }
    return parsed
  }

  private queued<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn)
    this.tail = run.catch(() => undefined)
    return run
  }
}
