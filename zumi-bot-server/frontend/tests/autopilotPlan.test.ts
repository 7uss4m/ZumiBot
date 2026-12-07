import { describe, expect, it } from 'vitest'
import type { AutopilotRun, PlanCard } from '@zumibot/shared/autopilot'
import { draftProblems, dropCard, dropTool, editCard, listOf, moveCard, planCardView, showsPlan } from '../src/state/autopilotPlan'

const c = (key: string, over: Partial<PlanCard> = {}): PlanCard => ({
  key,
  title: key,
  goal: 'g',
  covers: [],
  check: 'npm test',
  files: [],
  dependsOn: [],
  ...over
})
const draft = { cards: [c('a', { covers: ['B1'] }), c('b', { covers: ['B2'], dependsOn: ['a'] })], tools: ['Edit', 'Bash(npm test:*)'] }
const behavior = [
  { id: 'B1', text: 'one' },
  { id: 'B2', text: 'two' }
]

describe('plan draft edits', () => {
  it('moves a card up or down, never past the ends', () => {
    expect(moveCard(draft, 'b', -1).cards.map((x) => x.key)).toEqual(['b', 'a'])
    expect(moveCard(draft, 'a', -1)).toBe(draft)
    expect(moveCard(draft, 'b', 1)).toBe(draft)
  })
  it('drops a card with every dependency on it', () => {
    expect(dropCard(draft, 'a').cards).toEqual([c('b', { covers: ['B2'] })])
  })
  it('edits a card and drops a tool', () => {
    expect(editCard(draft, 'a', { title: 'A!' }).cards[0].title).toBe('A!')
    expect(dropTool(draft, 'Edit').tools).toEqual(['Bash(npm test:*)'])
  })
  it('reads typed lists, paths normalized', () => {
    expect(listOf('a, b\n a\n')).toEqual(['a', 'b'])
    expect(listOf('./src/x.ts, src//y/', true)).toEqual(['src/x.ts', 'src/y/'])
  })
  it('checks the draft by the server’s rules', () => {
    expect(draftProblems(draft, { behavior })).toEqual([])
    expect(draftProblems(dropCard(draft, 'a'), { behavior })).toEqual(['No card covers Behavior item B1.'])
  })
})

const run = (over: Partial<AutopilotRun>): AutopilotRun =>
  ({ id: 'r', chatId: 'c', stage: 'planReview', plan: draft, behavior, startedAt: 0, ...over }) as AutopilotRun

describe('planCardView', () => {
  it('lets the user edit only a plan waiting for review', () => {
    expect(planCardView(run({}))).toMatchObject({ editable: true, replan: true, cancel: true })
    expect(planCardView(run({ plan: undefined, note: 'The planner did not return a plan' }))).toMatchObject({
      editable: false,
      replan: true
    })
    expect(planCardView(run({ stage: 'planning', planTries: 1 })).status).toMatch(/try 2/)
  })
  it('says how many cards went on the board', () => {
    expect(planCardView(run({ stage: 'ready', cards: [{ key: 'a', todoId: 't', status: 'pending' }] })).status).toMatch(
      /1 card is on the board/
    )
    expect(showsPlan({ stage: 'ready' })).toBe(true)
    expect(showsPlan({ stage: 'specReview' })).toBe(false)
  })
})
