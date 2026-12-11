import { describe, expect, it } from 'vitest'
import type { AgentSummary, ChatMeta } from '@zumibot/shared/types'
import { EMBED_DEFAULTS, parseEmbedInput, type EmbedInput, type EmbedView } from '@zumibot/shared/embeds'
import {
  agentChoices,
  archivedMenuItems,
  chatPanelId,
  draftInput,
  draftOf,
  emptyDraft,
  embedFormErrors,
  hostNotes,
  inputOf,
  isWebsiteChat,
  supportBar,
  userSenderLabel,
  UNARCHIVE_TO_REPLY,
  supportReplyProblem,
  spendLine,
  linkNote,
  visitorLabel,
  splitEmbedChats,
  websiteRows
} from '../../src/state/embeds'

const chat = (id: string, o: Partial<ChatMeta> = {}): ChatMeta => ({
  id,
  agentName: 'support',
  sessionId: null,
  cwd: '/srv/docs',
  title: id,
  createdAt: 1,
  updatedAt: 1,
  inFlight: false,
  ...o
})
const visitor = (id: string, updatedAt: number, visitorId = 'abcd0123456789abcdefgh', embedId = 'e1'): ChatMeta =>
  chat(id, { updatedAt, embed: { embedId, visitorId } })

const good: EmbedInput = {
  name: 'acme-docs',
  agent: 'support',
  folder: '/srv/docs',
  origins: ['https://acme.com'],
  enabled: true,
  dailyCapUsd: 5,
  visitorDailyCapUsd: 0.5,
  visitorDailyMessages: 30
}

describe('splitEmbedChats', () => {
  it('keeps visitor chats out of the plain list and orders them newest activity first', () => {
    const a = chat('a')
    const w1 = visitor('w1', 10)
    const w2 = visitor('w2', 30)
    const w3 = visitor('w3', 20)
    const r = splitEmbedChats([w1, a, w2, w3])
    expect(r.plain).toEqual([a])
    expect(r.website.map((c) => c.id)).toEqual(['w2', 'w3', 'w1'])
  })

  it('does not change its input and breaks a tie by id', () => {
    const input = [visitor('b', 5), visitor('a', 5)]
    const r = splitEmbedChats(input)
    expect(r.website.map((c) => c.id)).toEqual(['a', 'b'])
    expect(input.map((c) => c.id)).toEqual(['b', 'a'])
  })

  it('handles no chats', () => {
    expect(splitEmbedChats([])).toEqual({ plain: [], website: [] })
  })
})

describe('websiteRows', () => {
  const names = { e1: 'acme-docs', e2: 'shop' }
  it('labels a visitor by the first four characters of its id and names the site beside it', () => {
    const rows = websiteRows([visitor('w1', 1, 'wxyz0123456789abcdefgh', 'e2')], names, '')
    expect(rows).toEqual([{ chat: expect.objectContaining({ id: 'w1' }), label: 'Visitor wxyz', site: 'shop' }])
  })

  it('has no site name for an embed that is gone', () => {
    expect(websiteRows([visitor('w1', 1, 'wxyz0123456789abcdefgh', 'e9')], names, '')[0].site).toBeNull()
  })

  it('matches a search on the label, the site name or the title', () => {
    const chats = [visitor('w1', 2, 'aaaa0123456789abcdefgh', 'e1'), visitor('w2', 1, 'bbbb0123456789abcdefgh', 'e2')]
    expect(websiteRows(chats, names, 'bbbb').map((r) => r.chat.id)).toEqual(['w2'])
    expect(websiteRows(chats, names, 'ACME').map((r) => r.chat.id)).toEqual(['w1'])
    expect(websiteRows(chats, names, '  ').map((r) => r.chat.id)).toEqual(['w1', 'w2'])
    expect(websiteRows(chats, names, 'nothing')).toEqual([])
  })
})

describe('isWebsiteChat and chatPanelId', () => {
  it('a website chat has no panel reads, whatever mode it is in', () => {
    const w = visitor('w', 1)
    expect(isWebsiteChat(w)).toBe(true)
    expect(chatPanelId(w)).toBeNull()
    expect(chatPanelId({ ...w, embed: { ...w.embed!, human: { since: 5 } } })).toBeNull()
  })

  it('a plain chat is not one and its panels read as before', () => {
    expect(isWebsiteChat(chat('a'))).toBe(false)
    expect(chatPanelId(chat('a'))).toBe('a')
  })

  it('no chat gives no id', () => {
    expect(chatPanelId(null)).toBeNull()
    expect(chatPanelId(undefined)).toBeNull()
  })
})

describe('supportBar', () => {
  const human = (since = 5): ChatMeta => ({
    ...visitor('w', 1),
    agentName: 'docs-helper',
    embed: { embedId: 'e1', visitorId: 'abcd0123456789abcdefgh', human: { since } }
  })
  const agentMode: ChatMeta = { ...visitor('w', 1), agentName: 'docs-helper' }

  it('with the agent answering: the owner may jump in, and nothing can be handed back', () => {
    expect(supportBar(agentMode)).toEqual({
      human: false,
      archived: false,
      banner: 'Visitors see your replies as Support team.',
      placeholder: 'Reply as Support team',
      handBack: null
    })
  })

  it('in human mode: says so and offers the way back to the agent by its name', () => {
    expect(supportBar(human())).toEqual({
      human: true,
      archived: false,
      banner: "You're answering. Visitors see your replies as Support team.",
      placeholder: 'Reply as Support team',
      handBack: 'Hand back to Docs Helper'
    })
  })

  it('a hand-back not yet answered is the agent answering again', () => {
    const back: ChatMeta = { ...agentMode, embed: { embedId: 'e1', visitorId: 'abcd0123456789abcdefgh', handedBack: { since: 5 } } }
    expect(supportBar(back).human).toBe(false)
    expect(supportBar(back).handBack).toBeNull()
  })
})

describe('supportBar on an archived chat', () => {
  it('has no reply box or hand back, and says to unarchive', () => {
    const c: ChatMeta = { ...visitor('w', 1), archivedAt: 50 }
    expect(supportBar(c)).toMatchObject({ archived: true, banner: `${UNARCHIVE_TO_REPLY}.`, handBack: null })
    expect(supportBar({ ...c, embed: { ...c.embed!, human: { since: 1 } } })).toMatchObject({ archived: true, human: true, handBack: null })
  })

  it('an unarchived chat is open again', () => {
    expect(supportBar({ ...visitor('w', 1), archivedAt: 50, unarchivedAt: 60 }).archived).toBe(false)
  })
})

describe('userSenderLabel', () => {
  it("names the owner's support reply, and nothing else", () => {
    expect(userSenderLabel({ by: 'support' })).toBe('Support team · you')
    expect(userSenderLabel({})).toBeNull()
  })
})

describe('supportReplyProblem', () => {
  it('has none for a message of 1 to the visitor limit', () => {
    expect(supportReplyProblem('hello')).toBeNull()
    expect(supportReplyProblem('x'.repeat(EMBED_DEFAULTS.textMax))).toBeNull()
  })

  it('says why a blank one or a long one cannot go', () => {
    expect(supportReplyProblem('   \n ')).toBe('Write a message first')
    expect(supportReplyProblem('x'.repeat(EMBED_DEFAULTS.textMax + 1))).toBe(`Keep it to ${EMBED_DEFAULTS.textMax} characters or fewer`)
  })

  it('counts the trimmed text, as the server does', () => {
    expect(supportReplyProblem(` ${'x'.repeat(EMBED_DEFAULTS.textMax)} `)).toBeNull()
  })
})

describe('embedFormErrors', () => {
  it('has no errors for a good input', () => {
    expect(embedFormErrors(good)).toEqual({})
  })

  it('names each bad field once, with the message parseEmbedInput gives', () => {
    const bad: Partial<EmbedInput> = { ...good, name: '', origins: ['http://acme.com'], dailyCapUsd: 0, color: 'red' }
    const errors = embedFormErrors(bad)
    expect(Object.keys(errors).sort()).toEqual(['color', 'dailyCapUsd', 'name', 'origins'])
    // The same words parseEmbedInput throws, not a copy of them.
    const said = (patch: Partial<EmbedInput>): string => {
      try {
        parseEmbedInput({ ...good, ...patch }, { httpLocalhost: false })
      } catch (e) {
        return (e as Error).message
      }
      return ''
    }
    expect(errors.name).toBe(said({ name: '' }))
    expect(errors.origins).toBe(said({ origins: ['http://acme.com'] }))
    expect(errors.dailyCapUsd).toBe(said({ dailyCapUsd: 0 }))
    expect(errors.color).toBe(said({ color: 'red' }))
  })

  it('asks for what is missing', () => {
    const errors = embedFormErrors({})
    expect(Object.keys(errors).sort()).toEqual(['agent', 'dailyCapUsd', 'folder', 'name', 'origins'])
  })

  it('checks the folder is absolute and the caps and message count', () => {
    const errors = embedFormErrors({ ...good, folder: 'docs', visitorDailyCapUsd: -1, visitorDailyMessages: 0 })
    expect(Object.keys(errors).sort()).toEqual(['folder', 'visitorDailyCapUsd', 'visitorDailyMessages'])
  })

  it('takes an http localhost origin, which only a server with the dev hook accepts', () => {
    expect(embedFormErrors({ ...good, origins: ['http://localhost:5173'] })).toEqual({})
  })
})

describe('draft', () => {
  const view: EmbedView = {
    ...good,
    id: 'e1',
    publicKey: 'pk_aaaaaaaaaaaaaaaaaaaaaa',
    createdAt: 1,
    greeting: 'Hi!',
    title: 'Docs help',
    color: '#336699',
    origins: ['https://acme.com', 'https://www.acme.com'],
    scriptTag: '<script></script>',
    spentTodayUsd: 0,
    trippedToday: false
  }

  it('inputOf keeps only what an editor sends', () => {
    expect(Object.keys(inputOf(view)).sort()).toEqual(
      [
        'agent',
        'color',
        'dailyCapUsd',
        'enabled',
        'folder',
        'greeting',
        'name',
        'origins',
        'title',
        'visitorDailyCapUsd',
        'visitorDailyMessages'
      ].sort()
    )
    expect(inputOf({ ...view, enabled: false }).enabled).toBe(false)
  })

  it('a new draft starts on the defaults with the first agent', () => {
    const d = emptyDraft('support')
    expect(d).toMatchObject({ agent: 'support', enabled: true, visitorDailyCapUsd: '0.50', visitorDailyMessages: '30', origins: '' })
    expect(d.name).toBe('')
  })

  it('round-trips an embed through its draft', () => {
    expect(draftInput(draftOf(view))).toEqual({
      name: 'acme-docs',
      agent: 'support',
      folder: '/srv/docs',
      origins: ['https://acme.com', 'https://www.acme.com'],
      enabled: true,
      greeting: 'Hi!',
      title: 'Docs help',
      color: '#336699',
      dailyCapUsd: 5,
      visitorDailyCapUsd: 0.5,
      visitorDailyMessages: 30
    })
  })

  it('reads origins one per line, ignoring blanks and spaces, and numbers from text', () => {
    const d = { ...draftOf(view), origins: ' https://a.com \n\n https://b.com\n', dailyCapUsd: '$7.5', visitorDailyMessages: '12' }
    const input = draftInput(d)
    expect(input.origins).toEqual(['https://a.com', 'https://b.com'])
    expect(input.dailyCapUsd).toBe(7.5)
    expect(input.visitorDailyMessages).toBe(12)
  })

  it('leaves an unreadable number as it was typed so the form reports it', () => {
    const input = draftInput({ ...draftOf(view), dailyCapUsd: 'lots', visitorDailyMessages: '1.5' })
    expect(embedFormErrors(input).dailyCapUsd).toBeDefined()
    expect(embedFormErrors(input).visitorDailyMessages).toBeDefined()
  })

  it('leaves out an empty greeting, title and color', () => {
    const input = draftInput({ ...draftOf(view), greeting: ' ', title: '', color: '' })
    expect(input).not.toHaveProperty('greeting')
    expect(input).not.toHaveProperty('title')
    expect(input).not.toHaveProperty('color')
  })
})

describe('agentChoices', () => {
  const agent = (name: string, o: Partial<AgentSummary> = {}): AgentSummary => ({
    filePath: `/a/${name}.md`,
    name,
    description: '',
    color: null,
    icon: null,
    error: null,
    builtIn: false,
    ...o
  })
  it('lists only agents that load and run on Claude, and never a built-in one', () => {
    const list = [
      agent('support'),
      agent('coder', { provider: 'codex' }),
      agent('broken', { error: 'bad file' }),
      agent('zumi-bot', { builtIn: true })
    ]
    expect(agentChoices(list).map((a) => a.name)).toEqual(['support'])
  })
})

describe('spendLine', () => {
  const v = (spent: number, cap: number, tripped = false): Pick<EmbedView, 'spentTodayUsd' | 'dailyCapUsd' | 'trippedToday'> => ({
    spentTodayUsd: spent,
    dailyCapUsd: cap,
    trippedToday: tripped
  })
  it('shows today against the cap', () => {
    expect(spendLine(v(0.1234, 5))).toBe('$0.12 of $5.00 today')
  })
  it('says when the cap stopped it', () => {
    expect(spendLine(v(5, 5, true))).toBe('$5.00 of $5.00 today, stopped until tomorrow')
  })
})

describe('linkNote', () => {
  it('warns that search follows a link out of the folder, only for a folder that holds one', () => {
    expect(linkNote({ linkedFolder: true })).toMatch(/holds a link.*outside it/)
    expect(linkNote({})).toBeNull()
  })
})

describe('hostNotes', () => {
  it('maps each warning to its sentence, and Local to the refusal', () => {
    expect(hostNotes({ mode: 'local', origin: null, warnings: [] })).toEqual(['Needs a VPS or Tailscale-served server'])
    const notes = hostNotes({ mode: 'vps', origin: 'https://x.ts.net', warnings: ['tailnet', 'internalTls', 'noProxyIp'] })
    expect(notes).toHaveLength(3)
    expect(notes[0]).toContain('Tailscale Funnel')
    expect(notes[1]).toContain('certificate')
    expect(notes[2]).toContain('per-visitor IP limits')
  })
  it('has none for a clean VPS', () => {
    expect(hostNotes({ mode: 'vps', origin: 'https://zumi.example', warnings: [] })).toEqual([])
  })
})

describe('visitorLabel', () => {
  it('is Visitor and the first four characters of the id', () => {
    expect(visitorLabel({ embedId: 'e1', visitorId: 'isZAabcdefghijklmnopqr' })).toBe('Visitor isZA')
  })
})

describe('archivedMenuItems', () => {
  it('offers a plain chat everything, Export included', () => {
    expect(archivedMenuItems(chat('a'))).toEqual(['unarchive', 'popout', 'copyLink', 'export', 'delete'])
  })
  it('offers a website chat only what the server allows: no Export (it shares through a refused call)', () => {
    expect(archivedMenuItems(visitor('w', 1))).toEqual(['unarchive', 'popout', 'copyLink', 'delete'])
  })
})

describe('draft blanks', () => {
  it('a blank per-visitor cap or message count leaves the field out, so the default applies', () => {
    const input = draftInput({
      ...emptyDraft('support'),
      name: 'n',
      folder: '/x',
      origins: 'https://a.com',
      dailyCapUsd: '5',
      visitorDailyCapUsd: ' ',
      visitorDailyMessages: ''
    })
    expect(input).not.toHaveProperty('visitorDailyCapUsd')
    expect(input).not.toHaveProperty('visitorDailyMessages')
    expect(embedFormErrors(input)).toEqual({})
  })
})

describe('field messages read as UI copy', () => {
  it('names no API field', () => {
    const all = Object.values(
      embedFormErrors({
        name: '',
        agent: '',
        folder: 'x',
        origins: [],
        dailyCapUsd: 0,
        visitorDailyCapUsd: 0,
        visitorDailyMessages: 0,
        color: 'red'
      })
    )
    expect(all).toHaveLength(8)
    for (const m of all) expect(m).not.toMatch(/dailyCapUsd|visitorDaily|origins|[a-z][A-Z]/)
  })
})
