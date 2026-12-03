import { randomBytes } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { scratchChild, scratchName } from '@zumibot/shared/scratch'

/** A fresh folder of its own for a chat started without a picked folder, so chats never share files. */
export async function newScratchFolder(home: string): Promise<string> {
  const dir = scratchChild(home, scratchName(new Date(), randomBytes(4).toString('hex')))
  await mkdir(dir, { recursive: true })
  return dir
}

export const NO_FRESH_FOLDER = 'No folder is set'

/** A routine's or workflow step's saved folder; '' is none, so the run gets a fresh one (absent maker: tests, which refuse). */
export async function runFolder(cwd: string, fresh: (() => Promise<string>) | undefined): Promise<string> {
  if (cwd) return cwd
  if (!fresh) throw new Error(NO_FRESH_FOLDER)
  return fresh()
}
