import { describe, expect, it } from 'vitest'
import {
  AUTOPILOT_QUESTIONS_MAX,
  NO_QUESTIONS_LEFT_TEXT,
  NO_QUESTIONS_TEXT,
  SPEC_SECTIONS,
  TOO_MANY_QUESTIONS_TEXT,
  isRunOpen,
  looksLikeSpec,
  questionGateText,
  specFileName,
  specFixPrompt,
  specRevisePrompt,
  specSlug,
  specWriterPrompt
} from '../src/autopilot'

describe('questionGateText over the whole spec', () => {
  const qs = (n: number) => ({ questions: Array.from({ length: n }, (_, i) => ({ question: `q${i}` })) })
  it('counts the questions earlier cards asked: 4 then 1 is fine, 4 then 2 is not', () => {
    expect(questionGateText(qs(4), false, 0)).toBeNull()
    expect(questionGateText(qs(1), false, 4)).toBeNull()
    expect(questionGateText(qs(2), false, 4)).toBe(`${TOO_MANY_QUESTIONS_TEXT} You have 1 left.`)
    expect(questionGateText(qs(1), false, 5)).toBe(NO_QUESTIONS_LEFT_TEXT)
  })
})

describe('questionGateText', () => {
  const qs = (n: number) => ({ questions: Array.from({ length: n }, (_, i) => ({ question: `q${i}` })) })
  it('lets up to five questions through', () => {
    expect(questionGateText(qs(AUTOPILOT_QUESTIONS_MAX), false)).toBeNull()
    expect(questionGateText(qs(1), false)).toBeNull()
  })
  it('refuses more than five, and any with --no-questions', () => {
    expect(questionGateText(qs(6), false)).toBe(`${TOO_MANY_QUESTIONS_TEXT} You have 5 left.`)
    expect(questionGateText(qs(1), true)).toBe(NO_QUESTIONS_TEXT)
  })
  it('leaves a malformed call to the CLI', () => {
    expect(questionGateText(null, false)).toBeNull()
    expect(questionGateText({ questions: 'x' }, false)).toBeNull()
  })
})

describe('spec file names', () => {
  it('slugs the first words of the first line', () => {
    expect(specSlug('Add CSV export to the Usage view, please now\nmore')).toBe('add-csv-export-to-the-usage')
    expect(specSlug('  ??  ')).toBe('autopilot')
  })
  it('follows the repo naming and skips a taken name', () => {
    expect(specFileName('2026-12-06', 'csv-export', new Set())).toBe('2026-12-06-csv-export-design.md')
    const taken = new Set(['2026-12-06-csv-export-design.md', '2026-12-06-csv-export-2-design.md'])
    expect(specFileName('2026-12-06', 'csv-export', taken)).toBe('2026-12-06-csv-export-3-design.md')
  })
})

describe('looksLikeSpec', () => {
  it('is true only for text with every section', () => {
    const full = SPEC_SECTIONS.map((s) => `## ${s}\ntext`).join('\n')
    expect(looksLikeSpec(full)).toBe(true)
    expect(looksLikeSpec('add CSV export')).toBe(false)
    expect(looksLikeSpec('## Goal\nx\n## Behavior\n1. y')).toBe(false)
  })
})

describe('writer prompts', () => {
  it('names the request, the path, every section and the question rules', () => {
    const p = specWriterPrompt({ input: ' add CSV export ', specPath: 'docs/s.md', noQuestions: false })
    expect(p).toContain('Request: add CSV export\n')
    for (const s of SPEC_SECTIONS) expect(p).toContain(`- ${s}\n`)
    expect(p).toContain(`at most ${AUTOPILOT_QUESTIONS_MAX} questions`)
    expect(p).toContain('(Recommended)')
    expect(p).toContain('Never ask the user something the repo answers')
    expect(p.endsWith('Spec written: docs/s.md')).toBe(true)
  })
  it('asks nothing with --no-questions', () => {
    const p = specWriterPrompt({ input: 'x', specPath: 's.md', noQuestions: true })
    expect(p).toContain('Ask the user nothing')
    expect(p).not.toContain('AskUserQuestion')
  })
  it('revises with the feedback, re-reading the file the user may have edited', () => {
    const p = specRevisePrompt(' drop B3 ', 's.md')
    expect(p).toContain('the user may have edited it')
    expect(p).toContain('\ndrop B3\n')
  })
  it('fixes with the problems listed', () => {
    expect(specFixPrompt([{ kind: 'uncheckedBehavior', item: 'B2' }], 's.md')).toContain('Behavior item B2 has no acceptance check')
  })
})

describe('isRunOpen', () => {
  it('is false once cancelled or interrupted', () => {
    expect(isRunOpen({ stage: 'writing' })).toBe(true)
    expect(isRunOpen({ stage: 'cancelled' })).toBe(false)
    expect(isRunOpen({ stage: 'interrupted' })).toBe(false)
  })
})
