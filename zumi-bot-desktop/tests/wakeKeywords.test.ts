import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { keywordsText, unknownTokens, WAKE_KEYWORDS, WAKE_LABEL } from '../src/wake/keywords'

const tokens = readFileSync(join(__dirname, '..', 'wake', 'tokens.txt'), 'utf8')

describe('wake keywords', () => {
  it('only use tokens the model knows', () => {
    expect(unknownTokens(WAKE_KEYWORDS, tokens)).toEqual([])
  })
  it('reports a token that is missing from tokens.txt', () => {
    expect(unknownTokens(['▁HE Y MI'], tokens)).toEqual(['MI'])
  })
  it('writes one labelled line per keyword', () => {
    const lines = keywordsText().split('\n')
    expect(lines).toHaveLength(WAKE_KEYWORDS.length)
    lines.forEach((line, i) => expect(line).toBe(`${WAKE_KEYWORDS[i]} @${WAKE_LABEL}`))
    expect(WAKE_LABEL).toBe('HEY_ZUMI')
  })
})
