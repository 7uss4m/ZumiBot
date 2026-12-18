import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import type { ChatItem } from '@zumibot/shared/types'
import { ChatStore } from '../../src/core/store/chatStore'
import { AttachmentStore } from '../../src/core/attachments/attachmentStore'
import { ChatService } from '../../src/core/chat/chatService'
import type { RunHandle, RunOutcome } from '../../src/core/chat/claudeRunner'
import { parseLine, type RunEvent } from '../../src/core/chat/streamParser'
import { captureName, imagesOf, saveToolImages, TOOL_IMAGES_MAX } from '../../src/core/chat/toolImages'

// A 24-byte PNG header: all the store's sniff reads.
const png = (w = 4, h = 3): Buffer => {
  const b = Buffer.alloc(24)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(b)
  b.write('IHDR', 12, 'ascii')
  b.writeUInt32BE(w, 16)
  b.writeUInt32BE(h, 20)
  return b
}
const b64 = png().toString('base64')
const block = (data = b64, media_type = 'image/png') => ({ type: 'image', source: { type: 'base64', media_type, data } })

describe('imagesOf', () => {
  it('keeps base64 image blocks in order and skips the rest', () => {
    expect(
      imagesOf([
        { type: 'text', text: 'shot' },
        block(),
        { type: 'image', source: { type: 'url', url: 'https://x/y.png' } },
        block(b64, 'image/svg+xml'),
        block('not base64!'),
        block(b64, 'image/jpeg')
      ])
    ).toEqual([
      { mime: 'image/png', data: b64 },
      { mime: 'image/jpeg', data: b64 }
    ])
    expect(imagesOf('text')).toEqual([])
    expect(imagesOf(Array.from({ length: TOOL_IMAGES_MAX + 3 }, () => block()))).toHaveLength(TOOL_IMAGES_MAX)
  })

  it('names captures from 1 with their type', () => {
    expect(captureName(0, 'image/png')).toBe('capture-1.png')
    expect(captureName(1, 'image/jpeg')).toBe('capture-2.jpg')
  })

  it('a tool_result line carries its images; the content still says [image]', () => {
    const line = JSON.stringify({
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'a' }, block()] }] }
    })
    expect(parseLine(line)).toEqual([
      { kind: 'toolResult', toolUseId: 't1', content: 'a\n[image]', isError: false, images: [{ mime: 'image/png', data: b64 }] }
    ])
  })
})

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-tool-images-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5 })
})

describe('AttachmentStore.saveImage', () => {
  it('writes the image into the chat folder; bytes that are no image are dropped', async () => {
    let n = 0
    const files = new AttachmentStore(join(dir, 'att'), () => `id${++n}`)
    const a = await files.saveImage('chat1', 'capture-1.png', png())
    expect(a).toEqual({ id: 'id1', name: 'capture-1.png', mime: 'image/png', size: 24, kind: 'image' })
    expect(await files.chatFile('chat1', 'id1')).toBe(join(dir, 'att', 'chat1', 'id1', 'capture-1.png'))
    expect(await files.saveImage('chat1', 'capture-2.png', Buffer.from('hello'))).toBeNull()
    expect(await fs.readdir(join(dir, 'att', 'chat1'))).toEqual(['id1'])
    expect(await files.saveImage('../x', 'a.png', png())).toBeNull()
  })

  it('saveToolImages keeps the saved ones and skips a failure', async () => {
    let calls = 0
    const sink = {
      saveImage: async (_c: string, name: string) => {
        calls++
        if (calls === 1) throw new Error('disk full')
        return { id: 'a', name, mime: 'image/png', size: 1, kind: 'image' as const }
      }
    }
    const got = await saveToolImages(sink, 'c', [
      { mime: 'image/png', data: b64 },
      { mime: 'image/png', data: b64 }
    ])
    expect(got.map((a) => a.name)).toEqual(['capture-2.png'])
  })
})

describe('a run whose tool returns a screenshot', () => {
  const ok: RunEvent = {
    kind: 'result',
    subtype: 'success',
    isError: false,
    numTurns: 1,
    sessionId: 's1',
    denials: [],
    windows: {},
    uuid: null,
    cost: null
  }
  const outcome: RunOutcome = {
    exitCode: 0,
    signal: null,
    stderr: '',
    spawnError: null,
    result: ok as RunOutcome['result'],
    stopped: false
  }
  const runWith = async (name: string) => {
    const store = new ChatStore(dir)
    let n = 0
    const files = new AttachmentStore(join(dir, 'att'), () => `f${++n}`)
    const events: RunEvent[] = [
      { kind: 'init', sessionId: 's1' },
      { kind: 'toolUse', id: 't1', name, input: {} },
      { kind: 'toolResult', toolUseId: 't1', content: '[image]', isError: false, images: [{ mime: 'image/png', data: b64 }] },
      { kind: 'assistantText', text: 'done' },
      ok
    ]
    let m = 0
    const svc = new ChatService({
      store,
      files,
      locate: async () => '/bin/claude',
      run: (o) =>
        ({
          stop: () => {},
          send: () => true,
          steer: () => false,
          done: new Promise<RunOutcome>((resolve) =>
            setImmediate(() => {
              events.forEach((e) => o.onEvent(e))
              resolve(outcome)
            })
          )
        }) as RunHandle,
      push: () => {},
      now: () => 1000 + m,
      newId: () => `x${++m}`,
      permissionMode: 'auto',
      disallowedToolsFor: () => []
    })
    const c = await store.create('helper', dir)
    await svc.send(c.id, 'shoot it')
    const items = await store.loadItems(c.id)
    return { chatId: c.id, files, tool: items.find((i): i is Extract<ChatItem, { type: 'tool' }> => i.type === 'tool')! }
  }

  it('keeps the image as a chat file on the tool item', async () => {
    const { chatId, files, tool } = await runWith('mcp__plugin_playwright_playwright__browser_take_screenshot')
    expect(tool.images).toEqual([{ id: 'f1', name: 'capture-1.png', mime: 'image/png', size: 24, kind: 'image' }])
    expect(tool.result).toBe('[image]')
    expect(await files.chatFile(chatId, 'f1')).not.toBeNull()
  })

  it("never keeps the built-in browser's or desktop's screenshots", async () => {
    for (const name of [
      'mcp__zumibot_browser__browser_screenshot',
      'mcp__zumibot_desktop__desktop_screenshot',
      'mcp__zumibot_desktop__desktop_click',
      'mcp__zumibot_computer__my_computer_screenshot',
      'mcp__zumibot_computer__my_computer_click'
    ]) {
      const { tool } = await runWith(name)
      expect(tool.images).toBeUndefined()
      if (!name.startsWith('mcp__zumibot_browser__')) expect(tool.result).toBe('Desktop command completed.')
    }
  })
})
