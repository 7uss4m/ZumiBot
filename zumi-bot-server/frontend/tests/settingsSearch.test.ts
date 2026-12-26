import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SETTINGS_SECTIONS, type SettingsSection } from '../src/state/route'
import { visibleSections } from '../src/state/settings'
import {
  itemPath,
  landingLabels,
  searchableItems,
  searchSettings,
  SETTINGS_HITS,
  SETTINGS_ITEMS,
  type SettingsItem
} from '../src/state/settingsSearch'

const all = searchableItems(SETTINGS_SECTIONS, true, true)
const find = (query: string, items: SettingsItem[] = all): string[] =>
  searchSettings(items, query, true).map((i) => `${i.section}/${i.label}`)

describe('searchSettings', () => {
  it('finds nothing for a blank query', () => {
    expect(find('')).toEqual([])
    expect(find('  ')).toEqual([])
  })
  it('finds a row by its label, whatever the case', () => {
    expect(find('THEME')[0]).toBe('general/Theme')
    expect(find('quiet hours')).toContain('notifications/Hold notifications at night')
  })
  it('finds a row by other words people use', () => {
    expect(find('dark')).toContain('general/Theme')
    expect(find('logout')).toContain('account/Sign out')
  })
  it('finds a row by its section and label together', () => {
    expect(find('jev key')[0]).toBe('jev/OpenRouter API key')
  })
  it('finds Local models by the names people know', () => {
    expect(find('lm studio')[0]).toBe('local/Local models')
    // The fork's Local AI and voice rows name Ollama and offline outright, so they may come first; Local models is still found.
    for (const q of ['ollama', 'offline']) expect(find(q)).toContain('local/Local models')
  })
  it('puts a section over its rows on a tie', () => {
    expect(find('vault')[0]).toBe('vault/Vault')
  })
  it('needs every word', () => {
    expect(find('theme zzz')).toEqual([])
  })
  it('caps the list', () => {
    expect(find('a')).toHaveLength(SETTINGS_HITS)
  })
})

describe('searchableItems', () => {
  it('leaves out what this server or shell does not have', () => {
    const local = searchableItems(visibleSections(false, false), false, false).map((i) => `${i.section}/${i.label}`)
    expect(local).not.toContain('general/SSH host')
    expect(local).not.toContain('sync/Switch server')
    expect(local.some((k) => /^(account|invites|island)\//.test(k))).toBe(false)
    const full = all.map((i) => `${i.section}/${i.label}`)
    expect(full).toEqual(expect.arrayContaining(['general/SSH host', 'sync/Switch server', 'sync/Sync & server', 'account/Sign out']))
  })
})

describe('itemPath and landingLabels', () => {
  const speed = all.find((i) => i.label === 'Speed')!
  it('says where an item is, and nothing for a section', () => {
    expect(itemPath(speed, false)).toBe('Voice › Read replies aloud')
    expect(
      itemPath(
        all.find((i) => i.page)!,
        false
      )
    ).toBe('')
  })
  it('lands on the item, then its stand-ins, then its group', () => {
    expect(landingLabels(speed)).toEqual(['Speed', 'Read aloud on replies', 'OpenRouter API key', 'Read replies aloud'])
  })
})

// The list is written by hand, so the pages' source keeps it honest both ways.
describe('SETTINGS_ITEMS and the pages', () => {
  const dir = join(import.meta.dirname, '../src/components')
  const read = (file: string): string => readFileSync(join(dir, file), 'utf8')
  const settings = read('Settings.tsx')
  const fn = (name: string): string => settings.slice(settings.indexOf(`function ${name}(`)).split(/\n}\n/, 1)[0]
  const SOURCES: Record<SettingsSection, string> = {
    general:
      fn('GeneralSettings') +
      fn('EditorHostSetting') +
      read('UiPrefSwitch.tsx') +
      read('RememberingSettings.tsx') +
      read('TerminalSettings.tsx'),
    notifications: read('NotificationsSettings.tsx'),
    vault: read('VaultSettings.tsx'),
    audit: read('AuditLogSettings.tsx'),
    'claude-code': read('ExtensionsSettings.tsx'),
    connectors: read('ConnectorsSettings.tsx'),
    channels: read('ChannelsSettings.tsx'),
    peers: read('PeersSettings.tsx'),
    chrome: read('ChromeSettings.tsx'),
    invites: read('InvitesSettings.tsx'),
    website: read('WebsiteSettings.tsx'),
    voice: read('VoiceSettings.tsx'),
    local: read('LocalModelsSettings.tsx') + read('OllamaRuntimeSection.tsx'),
    memory: read('MemorySettings.tsx'),
    jev: read('JevSettings.tsx'),
    twin: read('TwinSettings.tsx'),
    usage: read('UsageView.tsx'),
    sync: fn('SyncSettings'),
    backup: read('BackupSettings.tsx'),
    island: read('IslandSettings.tsx'),
    account: fn('AccountSettings'),
    diagnostics: read('DiagnosticsSettings.tsx'),
    about: fn('AboutSettings')
  }
  /** Labels on a page that search reaches under another entry, or that only name a value. */
  const COVERED: Partial<Record<SettingsSection, string[]>> = {
    channels: ['Run the bot here'],
    peers: ['Agents the other server may ask', 'That server'],
    sync: ['Sync your PC and VPS', 'Servers'],
    about: ['ZumiBot', 'Latest', 'Last checked']
  }
  const labelsIn = (source: string): string[] =>
    [
      ...source.matchAll(/className="set-label"[^>]*>\s*([^<{]+?)\s*</g),
      ...source.matchAll(/<(?:Row|Fact)\s+label="([^"]+)"/g),
      ...source.matchAll(/\blabel: '([^']+)',\s*hint:/g),
      ...source.matchAll(/^ {2}\['\w+', '([^']+)', ['"]/gm)
    ].map((m) => m[1])

  it('has a source for every Settings component', () => {
    const files = readdirSync(dir).filter((f) => /^[A-Z]\w*Settings\.tsx$/.test(f))
    for (const f of files)
      expect(
        Object.values(SOURCES).some((s) => s.includes(read(f))),
        f
      ).toBe(true)
  })
  it.each(SETTINGS_SECTIONS)('%s: every row is in the list', (section) => {
    const known = SETTINGS_ITEMS[section].flatMap((i) => [i.label, i.group]).concat(COVERED[section] ?? [])
    expect(labelsIn(SOURCES[section]).filter((l) => !known.includes(l))).toEqual([])
  })
  it.each(SETTINGS_SECTIONS)('%s: every item is on the page', (section) => {
    const source = SOURCES[section]
    // Built in the source from a platform, a tab or shared copy; checked by hand in the browser.
    const built = /^(channel|slack|ext-tab|usage-tab)-|^Remember approvals$| (Telegram|Slack)$/
    const lost = SETTINGS_ITEMS[section].flatMap((i) => {
      const own = i.testId ?? i.label
      const wanted = [own, ...(i.or ?? [])]
      return wanted.filter((w) => !built.test(w) && !source.includes(w))
    })
    expect(lost).toEqual([])
  })
})
