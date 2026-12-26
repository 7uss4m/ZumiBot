import { ENGINES } from '../src/engine'
import { expect, test } from 'vitest'
import { PRIVATE_REFUSAL, chatSource, isPrivateChat, privateRefusal, privateTitle } from '../src/privateChat'
import { boardPrompt, emptyBoard } from '../src/whiteboard'

test('private mark refuses hosted engines', () => {
  expect(privateRefusal({ private: true }, 'local')).toBeNull()
  for (const engine of ENGINES.filter((e) => e !== 'local')) expect(privateRefusal({ private: true }, engine)).toBe(PRIVATE_REFUSAL)
  expect(privateRefusal({}, 'claude')).toBeNull()
  expect(isPrivateChat(null)).toBe(false)
  expect(isPrivateChat({ private: true })).toBe(true)
})
test('only a chat that exists and is not private is open', () => {
  expect(chatSource({})).toBe('open')
  expect(chatSource({ private: true })).toBe('private')
  // Deleted while a helper was gathering its text.
  expect(chatSource(null)).toBe('private')
  expect(chatSource(undefined)).toBe('private')
})
test('private title uses the first line and cuts at a word', () => {
  expect(privateTitle('Fix  the login\nmore')).toBe('Fix the login')
  expect(privateTitle('word '.repeat(40))).toBe('word '.repeat(12).trim())
  expect(privateTitle('x'.repeat(80)).length).toBeLessThanOrEqual(60)
  expect(privateTitle('\n\n  Fix it')).toBe('Fix it')
  expect(privateTitle('😀'.repeat(80))).toBe('😀'.repeat(60))
})

test('a message that is mostly a whiteboard is named by its note', () => {
  expect(privateTitle(boardPrompt(emptyBoard(), 'Build this'))).toBe('Build this')
})
