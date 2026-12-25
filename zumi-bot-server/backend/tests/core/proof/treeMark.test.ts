import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { makeGit } from '../../../src/core/git/git'
import { isolatedGitEnv } from '../../support/gitEnv'
import { treeMark } from '../../../src/core/proof/treeMark'

it('tracks HEAD and each tracked or untracked change, excluding ignored files', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'proof-tree-'))
  const git = makeGit(isolatedGitEnv)
  const commit = async () => {
    await git(['add', '.'], cwd)
    await git(['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'test'], cwd)
  }
  try {
    expect(await treeMark(git, cwd)).toBeNull()
    await git(['init'], cwd)
    await writeFile(join(cwd, '.gitignore'), 'ignored\n')
    await writeFile(join(cwd, 'tracked'), 'one')
    await commit()
    let mark = await treeMark(git, cwd)
    expect(await treeMark(git, cwd)).toBe(mark)
    for (const [file, text] of [
      ['tracked', 'two longer'],
      ['new', 'one'],
      ['new', 'two longer']
    ]) {
      await writeFile(join(cwd, file!), text!)
      const next = await treeMark(git, cwd)
      expect(next).not.toBe(mark)
      mark = next
    }
    await commit()
    expect(await treeMark(git, cwd)).not.toBe(mark)
    mark = await treeMark(git, cwd)
    await writeFile(join(cwd, 'ignored'), 'ignored content')
    expect(await treeMark(git, cwd)).toBe(mark)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})
