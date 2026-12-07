import { expect, test } from 'vitest'
import { REWRITE_DRAFT_MAX_CHARS, rewriteIssue } from '../src/rewrite'

test('a draft with words can be rewritten', () => {
  expect(rewriteIssue('  fix the login bug pls  ')).toBeNull()
})

test('an empty, huge or command draft cannot', () => {
  expect(rewriteIssue('   \n ')).toBe('Type a draft first')
  expect(rewriteIssue('x'.repeat(REWRITE_DRAFT_MAX_CHARS + 1))).toBe('Too long to rewrite')
  expect(rewriteIssue('x'.repeat(REWRITE_DRAFT_MAX_CHARS))).toBeNull()
  expect(rewriteIssue(' /later 5pm ping me')).toBe('Commands are sent as typed')
})
