import { describe, expect, it } from 'vitest'
import {
  COUNCIL_MAX_MEMBERS,
  COUNCIL_MIN_MEMBERS,
  COUNCIL_TEXT,
  councilRefusal,
  isCouncil,
  sameEngineWarning
} from '@zumibot/shared/council'
import { roomRefusal } from '@zumibot/shared/engine'
import type { AgentSummary } from '@zumibot/shared/types'

const agent = (name: string, provider?: string): AgentSummary => ({ name, provider }) as unknown as AgentSummary
const agents = [agent('a'), agent('b'), agent('cx', 'codex'), agent('ac', 'acp'), agent('ui', 'ag-ui')]

describe('council constants', () => {
  it('holds the member range and fixed texts', () => {
    expect([COUNCIL_MIN_MEMBERS, COUNCIL_MAX_MEMBERS]).toEqual([2, 4])
    expect(COUNCIL_TEXT.noAnswers).toBe('No member could answer, so the council has no final answer.')
  })
})

describe('isCouncil', () => {
  it('is true only for a council room', () => {
    expect(isCouncil({ group: { mode: 'council' } as never })).toBe(true)
    expect(isCouncil({ group: {} as never })).toBe(false)
    expect(isCouncil({})).toBe(false)
  })
})

describe('councilRefusal', () => {
  it('refuses too few and too many members', () => {
    expect(councilRefusal(['a'], agents)).toBe('A council room needs 2 to 4 members.')
    expect(councilRefusal(['a', 'b', 'cx', 'ac', 'a'], agents)).toBe('A council room needs 2 to 4 members.')
  })
  it('refuses a member whose engine has no rooms', () => {
    expect(councilRefusal(['a', 'ui'], agents)).toBe(roomRefusal('ag-ui', 'ui'))
  })
  it('accepts claude, codex and acp together', () => {
    expect(councilRefusal(['a', 'cx', 'ac'], agents)).toBeNull()
  })
})

describe('sameEngineWarning', () => {
  it('warns when every member shares one engine', () => {
    expect(sameEngineWarning(['a', 'b'], agents)).toBe('All members run on Claude — a council works best across engines.')
  })
  it('is quiet across engines or with one member', () => {
    expect(sameEngineWarning(['a', 'cx'], agents)).toBeNull()
    expect(sameEngineWarning(['a'], agents)).toBeNull()
  })
})
