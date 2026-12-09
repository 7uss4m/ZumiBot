import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PinnedMiniApp } from '@zumibot/shared/miniApps'
import { loadRailMode, saveRailMode } from '../src/state/railMode'
import { APPS, appsFromPath, appsPath } from '../src/state/route'
import { appPath } from '../src/state/appLink'
import { paletteItems, paletteSections, type PaletteSources } from '../src/state/commandPalette'
import { miniAppUpdateDraft } from '../src/state/miniApps'

afterEach(() => vi.unstubAllGlobals())

const store = (init: Record<string, string> = {}) => {
  const data = { ...init }
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data[k] ?? null,
    setItem: (k: string, v: string) => void (data[k] = v)
  })
  return data
}

const makeApp = (id: string, title: string, extra: Partial<PinnedMiniApp> = {}): PinnedMiniApp => ({
  id,
  title,
  format: 'html',
  code: '<div>hi</div>',
  chatId: 'c1',
  messageId: 'm1',
  cwd: '/work/sales',
  trust: {},
  createdAt: 100,
  updatedAt: 200,
  lastOpenedAt: null,
  ...extra
})

describe('railMode apps', () => {
  it('saves and loads apps mode', () => {
    const data = store()
    saveRailMode('apps')
    expect(data['zumibot.railMode']).toBe('apps')
    expect(loadRailMode()).toBe('apps')
  })
})

describe('apps route re-exports', () => {
  it('re-exports APPS, appsPath, and appsFromPath from state/route', () => {
    expect(APPS).toBe('/apps')
    expect(appsPath(null)).toBe('/apps')
    expect(appsPath('app-1')).toBe('/apps/app-1')
    expect(appsFromPath('/apps')).toEqual({ appId: null })
    expect(appsFromPath('/apps/app-1')).toEqual({ appId: 'app-1' })
    expect(appsFromPath('/apps/a%20b')).toEqual({ appId: 'a b' })
    expect(appsFromPath('/apps/a/b')).toBeNull()
    expect(appsFromPath('/workflows')).toBeNull()
  })

  it('accepts /apps and /apps/<id> as in-app links', () => {
    const origin = 'https://bot.example.com'
    expect(appPath('/apps', origin)).toBe('/apps')
    expect(appPath('/apps/app-1', origin)).toBe('/apps/app-1')
  })
})

describe('command palette apps integration', () => {
  const baseSources = (apps: PinnedMiniApp[]): PaletteSources => ({
    chats: [],
    agents: [],
    routines: [],
    workflows: [],
    apps,
    vps: false,
    desktop: false,
    island: false
  })

  it('includes the Apps view and pinned Mini-Apps in paletteItems', () => {
    const apps = [
      makeApp('a1', 'Sales CSV Explorer', { format: 'tsx', cwd: '/repo/sales-data' }),
      makeApp('a2', 'JSON Formatter', { cwd: null })
    ]
    const items = paletteItems(baseSources(apps))

    expect(items.find((i) => i.key === 'view:apps')).toMatchObject({
      group: 'goto',
      label: 'Apps',
      icon: { kind: 'glyph', name: 'rail:apps' },
      target: { kind: 'view', view: 'apps' }
    })

    expect(items.find((i) => i.key === 'app:a1')).toMatchObject({
      group: 'apps',
      label: 'Sales CSV Explorer',
      detail: 'sales-data',
      tag: 'React',
      icon: { kind: 'glyph', name: 'rail:apps' },
      target: { kind: 'app', id: 'a1' }
    })

    expect(items.find((i) => i.key === 'app:a2')).toMatchObject({
      group: 'apps',
      label: 'JSON Formatter',
      tag: 'HTML',
      target: { kind: 'app', id: 'a2' }
    })
  })

  it('matches Apps view and pinned Mini-App titles in paletteSections', () => {
    const apps = [makeApp('a1', 'Sales CSV Explorer'), makeApp('a2', 'Regex Tester')]
    const items = paletteItems(baseSources(apps))

    const appsViewMatches = paletteSections(items, 'apps')
    expect(appsViewMatches[0]?.items.map((i) => i.key)).toContain('view:apps')

    const appMatches = paletteSections(items, 'sales csv')
    expect(appMatches.map((s) => [s.group, s.items.map((i) => i.key)])).toEqual([['apps', ['app:a1']]])
  })
})

describe('miniAppUpdateDraft', () => {
  it('builds a prefilled update prompt referencing the Mini-App title', () => {
    expect(miniAppUpdateDraft(makeApp('a1', 'Sales CSV Explorer'))).toContain('Sales CSV Explorer')
  })
})
