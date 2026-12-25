import { expect, test } from 'vitest'
import { SPEECH_PREVIEW_TEXT } from '@zumibot/shared/voice'
import { speechRequestText } from '../../src/http/speech'

test('private speech omits private text and sends ordinary text', async () => {
  const get = async (id: string) => ({ private: id === 'private' ? (true as const) : undefined })
  const sent: string[] = []
  for (const id of ['private', 'ordinary']) {
    try {
      const text = await speechRequestText({ chatId: id, text: `${id}-unique-speech` }, get)
      if (text) sent.push(text)
    } catch {
      /* the private request is refused */
    }
  }
  expect(sent).not.toContain('private-unique-speech')
  expect(sent).toContain('ordinary-unique-speech')
})

test('speech cannot submit gathered text without an open chat', async () => {
  const missing = async () => null
  expect(await speechRequestText({ text: 'secret' }, missing)).toBeNull()
  expect(await speechRequestText({ preview: true, text: 'secret' }, missing)).toBeNull()
  await expect(speechRequestText({ chatId: 'gone', text: 'secret' }, missing)).rejects.toThrow('This chat is private')
})

test('speech preview reads only its fixed sample', async () => {
  expect(await speechRequestText({ preview: true, text: SPEECH_PREVIEW_TEXT }, async () => null)).toBe(SPEECH_PREVIEW_TEXT)
})
