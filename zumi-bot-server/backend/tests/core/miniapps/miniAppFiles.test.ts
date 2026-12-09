import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { MINIAPP_FILE_MAX } from '@zumibot/shared/miniApps'
import { symlinksWork } from '../../support/platform'
import { readMiniAppFile } from '../../../src/core/miniapps/miniAppFiles'

let root: string
let home: string
let cwd: string

beforeEach(async () => {
  root = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-miniapp-files-'))
  home = join(root, 'home')
  cwd = join(home, 'workspace')
  await fs.mkdir(join(cwd, 'sub'), { recursive: true })
  await fs.mkdir(join(cwd, '.git'), { recursive: true })
  await fs.writeFile(join(cwd, 'notes.txt'), 'hello utf8 ✓', 'utf8')
  await fs.writeFile(join(cwd, 'sub', 'data.csv'), 'a,b\n1,2\n', 'utf8')
  await fs.writeFile(join(cwd, '.env'), 'SECRET=topsecret\n', 'utf8')
  await fs.writeFile(join(cwd, '.git', 'config'), '[core]\n', 'utf8')
  await fs.writeFile(join(home, 'outside.txt'), 'outside', 'utf8')
})

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true })
})

describe('readMiniAppFile', () => {
  it('reads regular UTF-8 files inside cwd via relative, absolute, or ~/ paths', async () => {
    const relRes = await readMiniAppFile(cwd, home, 'notes.txt')
    expect(relRes).toEqual({
      ok: true,
      content: 'hello utf8 ✓',
      size: Buffer.byteLength('hello utf8 ✓', 'utf8'),
      name: 'notes.txt'
    })

    const subRes = await readMiniAppFile(cwd, home, 'sub/data.csv')
    expect(subRes).toEqual({ ok: true, content: 'a,b\n1,2\n', size: 8, name: 'data.csv' })

    const absRes = await readMiniAppFile(cwd, home, join(cwd, 'notes.txt'))
    expect(absRes).toMatchObject({ ok: true, content: 'hello utf8 ✓', name: 'notes.txt' })

    const tildeRes = await readMiniAppFile(cwd, home, '~/workspace/sub/data.csv')
    expect(tildeRes).toMatchObject({ ok: true, content: 'a,b\n1,2\n', name: 'data.csv' })
  })

  it('rejects paths escaping cwd, secret paths, directories, and missing files', async () => {
    expect(await readMiniAppFile(cwd, home, '../outside.txt')).toMatchObject({ ok: false })
    expect(await readMiniAppFile(cwd, home, '~/outside.txt')).toMatchObject({ ok: false })
    expect(await readMiniAppFile(cwd, home, join(home, 'outside.txt'))).toMatchObject({ ok: false })
    expect(await readMiniAppFile(cwd, home, '.')).toMatchObject({ ok: false })
    expect(await readMiniAppFile(cwd, home, '')).toMatchObject({ ok: false })
    expect(await readMiniAppFile(cwd, home, 'notes.txt\0')).toMatchObject({ ok: false })

    // Secret files & directories
    expect(await readMiniAppFile(cwd, home, '.env')).toMatchObject({ ok: false })
    expect(await readMiniAppFile(cwd, home, '.git/config')).toMatchObject({ ok: false })

    // Directory or missing file
    expect(await readMiniAppFile(cwd, home, 'sub')).toMatchObject({ ok: false })
    expect(await readMiniAppFile(cwd, home, 'missing.txt')).toMatchObject({ ok: false })
  })

  it.skipIf(!symlinksWork)('rejects symlinks pointing outside cwd or to .env inside cwd', async () => {
    await fs.symlink(join(home, 'outside.txt'), join(cwd, 'escape-link.txt'), 'file')
    await fs.symlink(join(cwd, '.env'), join(cwd, 'innocent.txt'), 'file')
    await fs.symlink(join(cwd, 'notes.txt'), join(cwd, 'valid-link.txt'), 'file')

    expect(await readMiniAppFile(cwd, home, 'escape-link.txt')).toMatchObject({ ok: false })
    expect(await readMiniAppFile(cwd, home, 'innocent.txt')).toMatchObject({ ok: false })
    expect(await readMiniAppFile(cwd, home, 'valid-link.txt')).toMatchObject({
      ok: true,
      content: 'hello utf8 ✓',
      name: 'notes.txt'
    })
  })

  it('rejects binary files containing NUL bytes and files exceeding MINIAPP_FILE_MAX', async () => {
    await fs.writeFile(join(cwd, 'binary.bin'), Buffer.from([0x48, 0x69, 0x00, 0x21]))
    expect(await readMiniAppFile(cwd, home, 'binary.bin')).toMatchObject({ ok: false })

    const oversized = Buffer.alloc(MINIAPP_FILE_MAX + 1, 0x61)
    await fs.writeFile(join(cwd, 'huge.txt'), oversized)
    expect(await readMiniAppFile(cwd, home, 'huge.txt')).toMatchObject({ ok: false })

    const exact = Buffer.alloc(MINIAPP_FILE_MAX, 0x61)
    await fs.writeFile(join(cwd, 'exact.txt'), exact)
    expect(await readMiniAppFile(cwd, home, 'exact.txt')).toMatchObject({ ok: true, size: MINIAPP_FILE_MAX, name: 'exact.txt' })
  })
})
