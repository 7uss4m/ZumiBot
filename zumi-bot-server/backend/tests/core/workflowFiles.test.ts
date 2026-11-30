import { afterEach, beforeEach, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { copyRunFiles, removeRunFiles, runFilesDir } from '../../src/core/workflows/workflowFiles'

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-wf-files-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

it('copies downloads into the run folder, never over one another, and removes the folder with the run', async () => {
  await fs.writeFile(join(dir, 'a.pdf'), 'one')
  await fs.writeFile(join(dir, 'b.pdf'), 'two')
  const got = await copyRunFiles(dir, 'run-1', [
    { name: 'invoice.pdf', path: join(dir, 'a.pdf') },
    { name: 'invoice.pdf', path: join(dir, 'b.pdf') }
  ])
  expect(got.map((f) => f.name)).toEqual(['invoice.pdf', '2-invoice.pdf'])
  expect(got[0]!.path).toBe(join(dir, 'workflow-files', 'run-1', 'invoice.pdf'))
  expect(await fs.readFile(got[1]!.path, 'utf8')).toBe('two')
  await removeRunFiles(dir, ['run-1', 'never-existed'])
  await expect(fs.access(join(dir, 'workflow-files', 'run-1'))).rejects.toThrow()
})

it('refuses a run id that is not a plain name', async () => {
  expect(runFilesDir(dir, '../x')).toBeNull()
  expect(runFilesDir(dir, 'a/b')).toBeNull()
  expect(await copyRunFiles(dir, '../x', [{ name: 'f', path: join(dir, 'f') }])).toEqual([])
})
