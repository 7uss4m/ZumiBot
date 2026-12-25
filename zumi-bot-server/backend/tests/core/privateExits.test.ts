import { expect, it } from 'vitest'
import type { ChatMeta } from '@zumibot/shared/types'
import { Courier, type CourierDeps } from '../../src/core/teleport/courier'
import { createAttachmentsHandlers, type AttachmentsHandlerDeps } from '../../src/rpc/handlers/attachmentsHandlers'

const metas = [
  { cwd: '/', agentName: 'alpha', id: 'private', title: 'private-exit-secret', private: true },
  { cwd: '/', agentName: 'alpha', id: 'ordinary', title: 'ordinary-exit-text' }
] as ChatMeta[]
const get = async (id: string) => metas.find((m) => m.id === id) ?? null

it('private courier refuses private titles and preserves ordinary titles', async () => {
  const courier = new Courier({ store: { get } } as CourierDeps)
  const out: unknown[] = []
  try {
    out.push(await courier.chat('private'))
  } catch (err) {
    out.push(String(err))
  }
  out.push(await courier.chat('ordinary'))
  expect(JSON.stringify(out)).not.toContain('private-exit-secret')
  expect(JSON.stringify(out)).toContain('ordinary-exit-text')
})

it('private attachments omit private text and retain ordinary text', async () => {
  const h = createAttachmentsHandlers({
    chats: {
      get,
      loadItems: async (id: string) => [
        { type: 'user', id: 'u', text: id === 'private' ? 'private-exit-secret' : 'ordinary-exit-text', ts: 1 }
      ]
    },
    attachments: { stageBytes: async (name: string, bytes: Uint8Array) => ({ name, text: Buffer.from(bytes).toString() }) }
  } as unknown as AttachmentsHandlerDeps)
  const out = [
    await h['attachments:stageRef']({ kind: 'chat', id: 'private' }),
    await h['attachments:stageRef']({ kind: 'chat', id: 'ordinary' })
  ]
  expect(JSON.stringify(out)).not.toContain('private-exit-secret')
  expect(JSON.stringify(out)).toContain('ordinary-exit-text')
})

it('private attachments recheck a chat removed while items load', async () => {
  const sent: string[] = []
  let exists = true
  const h = createAttachmentsHandlers({
    chats: {
      get: async (id: string) => (id === 'private' && !exists ? null : get(id === 'private' ? 'ordinary' : id)),
      loadItems: async (id: string) => {
        if (id === 'private') exists = false
        return [{ type: 'user', id: 'u', text: id === 'private' ? 'private-race-secret' : 'ordinary-race-text', ts: 1 }]
      }
    },
    attachments: {
      stageBytes: async (_name: string, bytes: Uint8Array) => {
        sent.push(Buffer.from(bytes).toString())
        return { ok: true }
      }
    }
  } as unknown as AttachmentsHandlerDeps)
  await h['attachments:stageRef']({ kind: 'chat', id: 'private' })
  await h['attachments:stageRef']({ kind: 'chat', id: 'ordinary' })
  expect(JSON.stringify(sent)).not.toContain('private-race-secret')
  expect(JSON.stringify(sent)).toContain('ordinary-race-text')
})
