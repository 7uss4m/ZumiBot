import { describe, expect, it } from 'vitest'
import { PACK_EXPORT_ROUTE, packExportUrl, parseExportRequest, parsePackExportQuery, type ExportRequest } from '../src/agentPack'

const req: ExportRequest = {
  agent: 'reviewer',
  name: 'dev-team',
  description: 'Reviewer & friends, 100%',
  skills: ['pr-review', 'lint'],
  workflows: ['w1'],
  routines: ['r1', 'r2'],
  omitKeys: ['GITHUB_TOKEN']
}
const queryOf = (url: string) => new URLSearchParams(url.slice(url.indexOf('?') + 1))

describe('packExportUrl and parsePackExportQuery', () => {
  it('round trips a request, repeating the list parameters', () => {
    const url = packExportUrl(req)
    expect(url.startsWith(`${PACK_EXPORT_ROUTE}?`)).toBe(true)
    expect(queryOf(url).getAll('skill')).toEqual(['pr-review', 'lint'])
    expect(queryOf(url).getAll('omitKey')).toEqual(['GITHUB_TOKEN'])
    expect(parsePackExportQuery(queryOf(url))).toEqual(req)
  })

  it('takes a request with nothing chosen and no description', () => {
    expect(parsePackExportQuery(new URLSearchParams('agent=a&name=b'))).toEqual({
      agent: 'a',
      name: 'b',
      description: '',
      skills: [],
      workflows: [],
      routines: [],
      omitKeys: []
    })
  })

  it('refuses a missing or invalid agent or pack name', () => {
    for (const q of ['name=b', 'agent=a', 'agent=Bad&name=b', 'agent=a&name=b--c', `agent=a&name=${'x'.repeat(101)}`, 'agent=&name=b'])
      expect(parsePackExportQuery(new URLSearchParams(q)), q).toBeNull()
  })

  it('refuses a description over 300 characters, and takes exactly 300', () => {
    expect(parsePackExportQuery(new URLSearchParams({ agent: 'a', name: 'b', description: 'x'.repeat(301) }))).toBeNull()
    expect(parsePackExportQuery(new URLSearchParams({ agent: 'a', name: 'b', description: 'x'.repeat(300) }))).not.toBeNull()
  })

  it('refuses an empty, control-character or long list entry, and too many entries', () => {
    const base = 'agent=a&name=b'
    for (const q of [
      `${base}&skill=`,
      `${base}&workflow=a%00b`,
      `${base}&routine=${'x'.repeat(101)}`,
      `${base}&omitKey=1BAD`,
      `${base}&omitKey=A-B`
    ])
      expect(parsePackExportQuery(new URLSearchParams(q)), q).toBeNull()
    const many = Array.from({ length: 201 }, (_, i) => `skill=s${i}`).join('&')
    expect(parsePackExportQuery(new URLSearchParams(`${base}&${many}`))).toBeNull()
  })

  it('drops repeated entries', () => {
    expect(parsePackExportQuery(new URLSearchParams('agent=a&name=b&skill=s&skill=s'))?.skills).toEqual(['s'])
  })
})

describe('parseExportRequest', () => {
  it('rebuilds the request field by field, ignoring unknown keys', () => {
    expect(parseExportRequest({ ...req, extra: 1 })).toEqual(req)
  })

  it('refuses anything that is not an object with the right field types', () => {
    for (const v of [
      null,
      'x',
      [],
      { ...req, skills: 'pr-review' },
      { ...req, workflows: [1] },
      { ...req, description: 5 },
      { ...req, agent: 7 }
    ])
      expect(parseExportRequest(v)).toBeNull()
  })
})
