import { describe, expect, it, vi } from 'vitest'
import { PACK_TEXT, type ExportRequest } from '@zumibot/shared/agentPack'
import { createHandlers, type HandlerDeps } from '../../src/rpc/handlers'

const good: ExportRequest = { agent: 'reviewer', name: 'dev-team', description: '', skills: [], workflows: [], routines: [], omitKeys: [] }

const rig = () => {
  const packs = {
    exportPlan: vi.fn(async () => ({ agent: 'reviewer' })),
    exportPreview: vi.fn(async () => ({ error: null })),
    // 'live' is the one staged token; its choices must be exactly `{ ok: true }`.
    choicesFor: vi.fn((token: string, raw: unknown) => (token !== 'live' ? 'expired' : JSON.stringify(raw) === '{"ok":true}' ? raw : null)),
    install: vi.fn(async () => ({ ok: true })),
    discard: vi.fn()
  }
  return { packs, h: createHandlers({ packs } as unknown as HandlerDeps) }
}

describe('packs handlers', () => {
  it('exportPlan checks the agent name, then asks the service', async () => {
    const { h, packs } = rig()
    await h['packs:exportPlan']('reviewer')
    expect(packs.exportPlan).toHaveBeenCalledWith('reviewer')
    for (const bad of [7, null, 'Bad Name', '']) await expect(h['packs:exportPlan'](bad)).rejects.toThrow(/Name|agentName/)
    expect(packs.exportPlan).toHaveBeenCalledTimes(1)
  })

  it('exportPreview passes a rebuilt request on, and refuses a malformed one', async () => {
    const { h, packs } = rig()
    await h['packs:exportPreview']({ ...good, extra: 'ignored' })
    expect(packs.exportPreview).toHaveBeenCalledWith(good)
    for (const bad of [
      null,
      'x',
      { ...good, skills: 'a' },
      { ...good, name: 'Bad' },
      { ...good, description: 'x'.repeat(301) },
      { ...good, omitKeys: ['no-dash'] }
    ])
      await expect(h['packs:exportPreview'](bad)).rejects.toThrow('Bad export options')
    expect(packs.exportPreview).toHaveBeenCalledTimes(1)
  })

  it('install checks the token, then the choices against the staged pack, and only then asks the service', async () => {
    const { h, packs } = rig()
    expect(await h['packs:install']('live', { ok: true })).toEqual({ ok: true })
    expect(packs.install).toHaveBeenCalledWith('live', { ok: true })
    // An unknown or expired token is an answer, not a throw, and nothing is installed.
    expect(await h['packs:install']('gone', { ok: true })).toEqual({ ok: false, error: PACK_TEXT.expired })
    // Choices that do not fit the staged pack never reach the service (it would throw on a name it does not know).
    for (const bad of [null, 'x', { nope: 1 }, [], 7]) await expect(h['packs:install']('live', bad)).rejects.toThrow('Bad pack choices')
    for (const token of [7, null, undefined]) await expect(h['packs:install'](token, { ok: true })).rejects.toThrow(/token/)
    expect(packs.install).toHaveBeenCalledTimes(1)
  })

  it('discard checks the token and drops it', async () => {
    const { h, packs } = rig()
    await h['packs:discard']('live')
    expect(packs.discard).toHaveBeenCalledWith('live')
    await expect(h['packs:discard'](5)).rejects.toThrow(/token/)
    expect(packs.discard).toHaveBeenCalledTimes(1)
  })

  it('records no launch trust: packs:install never touches it (agents:save is the only handler that does)', async () => {
    const launchTrust = { confirm: vi.fn(), rename: vi.fn(), remove: vi.fn(), confirmed: vi.fn() }
    const packs = {
      choicesFor: () => ({}),
      install: vi.fn(async () => ({ ok: true })),
      discard: vi.fn()
    }
    const h = createHandlers({ packs, launchTrust } as unknown as HandlerDeps)
    await h['packs:install']('t', {})
    expect(Object.values(launchTrust).every((f) => f.mock.calls.length === 0)).toBe(true)
  })

  it('is unavailable when no service is wired', async () => {
    const h = createHandlers({} as unknown as HandlerDeps)
    await expect(h['packs:exportPlan']('reviewer')).rejects.toThrow(/not available/)
  })
})
