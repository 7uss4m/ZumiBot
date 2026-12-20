import { it, expect } from 'vitest'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TurnTimesStore } from '../../../src/core/usage/turnTimesStore'
it('skips broken lines, caps each agent and persists rename', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'turn-times-'))
  try {
    const file = join(dir, 'times')
    const r = { agent: 'a', at: 0, ms: 1, chars: 0, attach: false, tools: [] }
    await writeFile(
      file,
      [...Array.from({ length: 205 }, (_, at) => JSON.stringify({ ...r, at })), JSON.stringify({ ...r, agent: 'b' }), '{"bad"'].join('\n')
    )
    const s = new TurnTimesStore(file)
    expect((await s.load()).filter((r) => r.agent === 'a')).toHaveLength(200)
    await s.renameAgent('a', 'new')
    const rows = await new TurnTimesStore(file).load()
    expect(rows.filter((r) => r.agent === 'new')).toHaveLength(200)
    expect(rows.filter((r) => r.agent === 'b')).toHaveLength(1)
    await s.append({ ...r, agent: 'new', at: 999 })
    expect((await s.load()).filter((r) => r.agent === 'new')).toHaveLength(200)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
