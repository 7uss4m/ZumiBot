import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { DEFAULT_CHANNEL_TOGGLES } from '@zumibot/shared/notify'
import { ChannelStore } from '../../src/core/channels/channelStore'

let dir: string

beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-channelstore-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

describe('ChannelStore notify toggles', () => {
  it('old channel file reads reminders on', async () => {
    // A file from before reminders: its notify object has no `reminders`, and an old one has no notify at all.
    const { reminders: _r, ...old } = DEFAULT_CHANNEL_TOGGLES
    await fs.writeFile(
      join(dir, 'channels.json'),
      JSON.stringify({ v: 1, telegram: { run: true, notify: { ...old, replied: true } }, slack: { run: false } })
    )
    const all = await new ChannelStore(dir).get()
    expect(all.telegram.notify).toEqual({ ...DEFAULT_CHANNEL_TOGGLES, replied: true, reminders: true })
    expect(all.slack.notify.reminders).toBe(true)
    // The others stay off: only this one kind defaults to on.
    expect(all.slack.notify.replied).toBe(false)
  })

  it('keeps a reminders toggle the user turned off', async () => {
    await fs.writeFile(
      join(dir, 'channels.json'),
      JSON.stringify({ v: 1, telegram: { notify: { ...DEFAULT_CHANNEL_TOGGLES, reminders: false } } })
    )
    expect((await new ChannelStore(dir).get()).telegram.notify.reminders).toBe(false)
  })
})

describe('ChannelStore quietHours', () => {
  it('an old channels.json reads quietHours as on', async () => {
    await fs.writeFile(join(dir, 'channels.json'), JSON.stringify({ v: 1, telegram: { run: true }, slack: { run: false } }))
    const all = await new ChannelStore(dir).get()
    expect(all.telegram.quietHours).toBe(true)
    expect(all.slack.quietHours).toBe(true)
  })

  it('a bad value reads as on, a boolean is kept', async () => {
    await fs.writeFile(join(dir, 'channels.json'), JSON.stringify({ v: 1, telegram: { quietHours: 'no' }, slack: { quietHours: false } }))
    const all = await new ChannelStore(dir).get()
    expect(all.telegram.quietHours).toBe(true)
    expect(all.slack.quietHours).toBe(false)
  })

  it('update persists it and the other fields stay', async () => {
    const store = new ChannelStore(dir)
    await store.update('telegram', (t) => ({ ...t, quietHours: false, run: true }))
    const again = await new ChannelStore(dir).platform('telegram')
    expect(again.quietHours).toBe(false)
    expect(again.run).toBe(true)
  })
})
