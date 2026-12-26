import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import type { ChatMeta } from '@zumibot/shared/types'
import { GitChangesService } from '../../../src/core/git/changes'
import {
  commitMessagePrompt,
  CommitMessages,
  NO_COMMIT_ANSWER,
  NO_COMMIT_CHANGES,
  parseCommitMessage,
  PRIVATE_COMMIT_REFUSAL,
  type CommitMessageInput
} from '../../../src/core/git/commitMessages'
import { makeGit } from '../../../src/core/git/git'
import { isolatedGitEnv } from '../../support/gitEnv'

const sh = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, env: isolatedGitEnv(), encoding: 'utf8' })
const tmps: string[] = []
afterEach(async () => {
  await Promise.all(tmps.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })))
})
async function makeRepo(): Promise<string> {
  const repo = await fs.realpath(await fs.mkdtemp(join(os.tmpdir(), 'zumibot-message-')))
  tmps.push(repo)
  sh(repo, 'init', '-q', '-b', 'main')
  sh(repo, 'config', 'user.email', 't@example.com')
  sh(repo, 'config', 'user.name', 'T')
  await fs.writeFile(join(repo, 'a.ts'), 'a\n')
  await fs.writeFile(join(repo, 'b.ts'), 'b\n')
  sh(repo, 'add', '-A')
  sh(repo, 'commit', '-q', '-m', 'Start the project', '-m', 'With a reason')
  return repo
}
function service(cwd: string, extra: Partial<ChatMeta> = {}, answer: string | null = 'Done') {
  const call = vi.fn(async (_id: string, _input: CommitMessageInput, _signal: AbortSignal) => answer)
  const s = new CommitMessages({
    chat: async () => ({ id: 'c1', cwd, ...extra }) as unknown as ChatMeta,
    items: async () => [],
    git: new GitChangesService(makeGit(isolatedGitEnv)),
    secrets: () => ({ values: ['hunter2-hunter2'], cards: [] }),
    call
  })
  return { s, call }
}

describe('CommitMessages', () => {
  it('reads only the staged part once something is staged, else every change, with the recent messages', async () => {
    const repo = await makeRepo()
    await fs.writeFile(join(repo, 'a.ts'), 'staged line\n')
    await fs.writeFile(join(repo, 'b.ts'), 'other line\n')
    const { s, call } = service(repo)
    expect(await s.write('c1')).toBe('Done')
    expect(call.mock.calls[0][1].diff).toContain('other line')
    expect(call.mock.calls[0][1].recent).toEqual(['Start the project\n\nWith a reason'])
    sh(repo, 'add', 'a.ts')
    await fs.writeFile(join(repo, 'a.ts'), 'staged line\nedited after\n')
    await s.write('c1')
    const { diff } = call.mock.calls[1][1]
    expect(diff).toContain('staged line')
    expect(diff).not.toContain('edited after')
    expect(diff).not.toContain('other line')
  })

  it('never sends a secret file or a vault value', async () => {
    const repo = await makeRepo()
    await fs.writeFile(join(repo, '.env'), 'TOKEN=abc-secret\n')
    await fs.writeFile(join(repo, 'a.ts'), 'const p = "hunter2-hunter2"\n')
    const { s, call } = service(repo)
    await s.write('c1')
    const prompt = commitMessagePrompt(call.mock.calls[0][1])
    expect(prompt).toContain('.env (untracked, secret)')
    expect(prompt).not.toContain('abc-secret')
    expect(prompt).not.toContain('hunter2')
  })

  it('private commit messages send nothing while ordinary changes are described', async () => {
    const repo = await makeRepo()
    await fs.writeFile(join(repo, 'a.ts'), 'x\n')
    const priv = service(repo, { private: true })
    await expect(priv.s.write('c1')).rejects.toThrow(PRIVATE_COMMIT_REFUSAL)
    expect(priv.call).not.toHaveBeenCalled()
    const open = service(repo)
    expect(await open.s.write('c1')).toBe('Done')
    expect(open.call).toHaveBeenCalledTimes(1)
  })

  it('refuses a clean folder without a call, and says when no answer came', async () => {
    const repo = await makeRepo()
    const clean = service(repo)
    await expect(clean.s.write('c1')).rejects.toThrow(NO_COMMIT_CHANGES)
    expect(clean.call).not.toHaveBeenCalled()
    await fs.writeFile(join(repo, 'a.ts'), 'x\n')
    await expect(service(repo, {}, null).s.write('c1')).rejects.toThrow(NO_COMMIT_ANSWER)
  })
})

describe('parseCommitMessage', () => {
  it('takes the structured answer or its text, and nothing else', () => {
    expect(parseCommitMessage(JSON.stringify({ structured_output: { message: ' Add x\n' } }))).toBe('Add x')
    expect(parseCommitMessage(JSON.stringify({ result: '{"message":"Add y"}' }))).toBe('Add y')
    expect(parseCommitMessage(JSON.stringify({ is_error: true, structured_output: { message: 'x' } }))).toBeNull()
    expect(parseCommitMessage(JSON.stringify({ structured_output: { message: ' ' } }))).toBeNull()
    expect(parseCommitMessage('nope')).toBeNull()
  })
})
