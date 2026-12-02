import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  addServer,
  defaultLabel,
  loadLastTheme,
  loadServerList,
  localRunsInWsl,
  managerRows,
  knownServer,
  moveServer,
  moveTarget,
  parseServerChoice,
  planViews,
  removeServer,
  renameServer,
  saveLastTheme,
  saveServerList,
  selectServer,
  serverOrigin,
  setLocalPort,
  setServerUrl,
  type ServerEntry,
  type ServerList
} from '../src/main/servers'

describe('parseServerChoice', () => {
  it("accepts {kind:'vps', url:'https://zumibot-server.mhdaljuboori.me'}", () => {
    expect(parseServerChoice({ kind: 'vps', url: 'https://zumibot-server.mhdaljuboori.me' })).toEqual({
      kind: 'vps',
      url: 'https://zumibot-server.mhdaljuboori.me'
    })
  })

  it('accepts local, and drops extra fields', () => {
    expect(parseServerChoice({ kind: 'local', url: 'https://x.test' })).toEqual({ kind: 'local', port: 4318 })
  })

  it('keeps a valid local port and rejects the rest', () => {
    expect(parseServerChoice({ kind: 'local', port: 5000 })).toEqual({ kind: 'local', port: 5000 })
    for (const port of [80, '5000', 70000, 1023, 5000.5, null]) expect(parseServerChoice({ kind: 'local', port })).toBeNull()
  })

  it('normalises a trailing slash to the bare origin', () => {
    expect(parseServerChoice({ kind: 'vps', url: 'https://zumibot-server.mhdaljuboori.me/' })).toEqual({
      kind: 'vps',
      url: 'https://zumibot-server.mhdaljuboori.me'
    })
  })

  it('rejects a url with a path', () => {
    expect(parseServerChoice({ kind: 'vps', url: 'https://zumibot-server.mhdaljuboori.me/app' })).toBeNull()
    expect(parseServerChoice({ kind: 'vps', url: 'https://zumibot-server.mhdaljuboori.me/?a=1' })).toBeNull()
    expect(parseServerChoice({ kind: 'vps', url: 'https://u:p@zumibot-server.mhdaljuboori.me' })).toBeNull()
  })

  it('rejects http://example.com', () => {
    expect(parseServerChoice({ kind: 'vps', url: 'http://example.com' })).toBeNull()
    expect(parseServerChoice({ kind: 'vps', url: 'http://127.0.0.1:8080' })).toBeNull() // packaged: no loopback http
  })

  it('allows loopback http only when asked (unpackaged dev)', () => {
    expect(parseServerChoice({ kind: 'vps', url: 'http://127.0.0.1:8080' }, { allowLoopbackHttp: true })).toEqual({
      kind: 'vps',
      url: 'http://127.0.0.1:8080'
    })
    expect(parseServerChoice({ kind: 'vps', url: 'http://localhost:8080' }, { allowLoopbackHttp: true })).not.toBeNull()
    expect(parseServerChoice({ kind: 'vps', url: 'http://example.com' }, { allowLoopbackHttp: true })).toBeNull()
  })

  it('runs local mode in WSL only on Windows, and only when asked', () => {
    expect(localRunsInWsl('linux')).toBe(false)
    expect(localRunsInWsl('darwin')).toBe(false)
    // Windows runs natively; WSL2 only when asked for.
    expect(localRunsInWsl('win32', {})).toBe(false)
    expect(localRunsInWsl('win32', { ZUMIBOT_LOCAL_WSL: '1' })).toBe(true)
    expect(localRunsInWsl('linux', { ZUMIBOT_LOCAL_WSL: '1' })).toBe(false)
  })

  it('rejects garbage → null', () => {
    for (const raw of [
      null,
      undefined,
      5,
      'x',
      [],
      {},
      { kind: 'vps' },
      { kind: 'vps', url: 3 },
      { kind: 'other' },
      { kind: 'vps', url: 'nope' }
    ]) {
      expect(parseServerChoice(raw)).toBeNull()
    }
  })
})

describe('server.json', () => {
  let dir: string
  let file: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cb-servers-'))
    file = join(dir, 'server.json')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const pc = { servers: [{ id: 'aaaaaaaa', label: 'This PC', kind: 'local' as const, port: 4318 }], selected: 'aaaaaaaa' }

  it('keeps lastTheme across list saves, and ignores a bad one', () => {
    saveServerList(file, pc)
    saveLastTheme(file, 'dark')
    expect(loadLastTheme(file)).toBe('dark')
    saveServerList(file, { ...pc, selected: null })
    expect(loadLastTheme(file)).toBe('dark')
    expect(loadServerList(file).servers).toEqual(pc.servers)
    writeFileSync(file, JSON.stringify({ kind: 'local', lastTheme: 'neon' }))
    expect(loadLastTheme(file)).toBeNull()
  })

  it('saving a theme before any server does not invent one', () => {
    saveLastTheme(file, 'light')
    expect(loadServerList(file)).toEqual({ servers: [], selected: null })
    expect(loadLastTheme(file)).toBe('light')
  })
})

describe('server list v2', () => {
  let dir: string
  let file: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cb-servers-'))
    file = join(dir, 'server.json')
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const ID = /^[0-9a-f]{8}$/
  const vps = (n: number): ServerEntry => ({ id: `id${n}`, label: `S${n}`, kind: 'vps', url: `https://s${n}.example.com` })
  const list = (...servers: ServerEntry[]): ServerList => ({ servers, selected: servers[0]?.id ?? null })

  it('reads a v1 local file as a one-server list', () => {
    writeFileSync(file, JSON.stringify({ kind: 'local', port: 5000, lastTheme: 'dark' }))
    const l = loadServerList(file)
    expect(l.servers).toEqual([{ id: expect.stringMatching(ID), label: 'This PC', kind: 'local', port: 5000 }])
    expect(l.selected).toBe(l.servers[0]?.id)
    expect(loadLastTheme(file)).toBe('dark')
  })

  it("reads a v1 vps file with the host's first label", () => {
    writeFileSync(file, JSON.stringify({ kind: 'vps', url: 'https://zumibot-mac.tail73f97a.ts.net' }))
    expect(loadServerList(file).servers[0]).toMatchObject({
      label: 'zumibot-mac',
      kind: 'vps',
      url: 'https://zumibot-mac.tail73f97a.ts.net'
    })
    expect(defaultLabel({ kind: 'vps', url: 'http://127.0.0.1:8080' })).toBe('127.0.0.1')
  })

  it('reads a missing or broken file as empty', () => {
    expect(loadServerList(file)).toEqual({ servers: [], selected: null })
    for (const body of ['{nope', '[]', 'null', '{"v":2,"servers":"x"}', '{"v":2,"servers":[null,5,"x"]}']) {
      writeFileSync(file, body)
      expect(loadServerList(file)).toEqual({ servers: [], selected: null })
    }
  })

  it('round-trips v2 and keeps lastTheme', () => {
    saveLastTheme(file, 'dark')
    const l: ServerList = { servers: [{ id: 'aaaaaaaa', label: 'PC', kind: 'local', port: 4318 }, vps(1)], selected: 'id1' }
    saveServerList(file, l)
    expect(loadServerList(file)).toEqual(l)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ v: 2, lastTheme: 'dark' })
    expect(loadLastTheme(file)).toBe('dark')
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
  })

  it('drops invalid v2 entries', () => {
    const many = Array.from({ length: 10 }, (_, i) => vps(i + 10))
    writeFileSync(
      file,
      JSON.stringify({
        v: 2,
        servers: [
          { id: 'a1', label: 'A', kind: 'local', port: 4318 },
          { id: 'bad-url', label: 'B', kind: 'vps', url: 'http://example.com' },
          { id: 'a2', label: 'Second local', kind: 'local', port: 5000 },
          { id: 'dup-origin', label: 'D', kind: 'local', port: 4318 },
          { label: 'no id', kind: 'vps', url: 'https://noid.example.com' },
          { id: 'x/y', label: 'bad id', kind: 'vps', url: 'https://badid.example.com' },
          { id: 'a1', label: 'dup id', kind: 'vps', url: 'https://dupid.example.com' },
          { id: 'e1', label: '', kind: 'vps', url: 'https://empty.example.com' },
          { id: 'e2', label: 'x'.repeat(25), kind: 'vps', url: 'https://long.example.com' },
          ...many
        ],
        selected: 'gone'
      })
    )
    const l = loadServerList(file)
    expect(l.servers).toHaveLength(9) // the tenth valid entry is cut
    expect(l.servers.map((s) => s.id).slice(0, 3)).toEqual(['a1', 'e1', 'e2'])
    expect(l.servers[1]?.label).toBe('empty')
    expect(l.servers[2]?.label).toBe('long')
    expect(l.servers.filter((s) => s.kind === 'local')).toHaveLength(1)
    expect(l.selected).toBe('a1')
  })

  it('setServerUrl moves a hosted server, and its name follows only while it was the default', () => {
    const base = list(
      { id: 'v1', label: 'zumibt', kind: 'vps', url: 'https://zumibt.example.com' },
      { id: 'v2', label: 'Home Mac', kind: 'vps', url: 'https://mac.example.com' }
    )
    const a = setServerUrl(base, 'v1', 'https://zumibot.example.com') as ServerList
    expect(a.servers[0]).toEqual({ id: 'v1', label: 'zumibot', kind: 'vps', url: 'https://zumibot.example.com' })
    const b = setServerUrl(base, 'v2', 'https://mini.example.com') as ServerList
    expect(b.servers[1]).toMatchObject({ label: 'Home Mac', url: 'https://mini.example.com' })
    expect(setServerUrl(base, 'v1', 'https://mac.example.com')).toEqual({ error: 'That server is already in the list.' })
    expect(setServerUrl(list({ id: 'l1', label: 'PC', kind: 'local', port: 4318 }), 'l1', 'https://x.example.com')).toEqual({
      error: 'Only a server you host has an address.'
    })
  })

  it('setLocalPort moves only the Local server, keeping its id, name and place', () => {
    const base = list(vps(1), { id: 'l1', label: 'PC', kind: 'local', port: 4318 })
    const next = setLocalPort(base, 'l1', 4400) as ServerList
    expect(next.servers[1]).toEqual({ id: 'l1', label: 'PC', kind: 'local', port: 4400 })
    expect(next.servers[0]).toBe(base.servers[0])
    expect(setLocalPort(base, base.servers[0]!.id, 4400)).toEqual({ error: 'Only the server on this computer has a port.' })
    expect(base.servers[1]).toMatchObject({ port: 4318 }) // input untouched
  })

  it('addServer enforces the list rules', () => {
    const base = list({ id: 'l1', label: 'PC', kind: 'local', port: 4318 }, vps(1))
    expect(addServer(base, { kind: 'local', port: 5000 })).toEqual({ error: 'Only one Local server can be added.' })
    expect(addServer(base, { kind: 'vps', url: 'https://s1.example.com' })).toEqual({ error: 'That server is already in the list.' })
    const full = list(...Array.from({ length: 9 }, (_, i) => vps(i)))
    expect(addServer(full, { kind: 'vps', url: 'https://new.example.com' })).toEqual({ error: 'At most 9 servers.' })
    const ok = addServer(base, { kind: 'vps', url: 'https://zumibot-mac.tail73f97a.ts.net' }, 'newid') as ServerList
    expect(ok.servers[2]).toEqual({ id: 'newid', label: 'zumibot-mac', kind: 'vps', url: 'https://zumibot-mac.tail73f97a.ts.net' })
    expect(ok.selected).toBe('l1')
    expect(base.servers).toHaveLength(2) // input untouched
    const first = addServer({ servers: [], selected: null }, { kind: 'local', port: 4318 }) as ServerList
    expect(first.servers[0]?.id).toMatch(ID)
    expect(first.selected).toBe(first.servers[0]?.id)
  })

  it('renameServer trims and bounds', () => {
    const l = list(vps(1), vps(2))
    expect((renameServer(l, 'id2', '  Mac  ') as ServerList).servers[1]?.label).toBe('Mac')
    for (const bad of ['', '   ', 'x'.repeat(25)]) {
      expect(renameServer(l, 'id2', bad)).toEqual({ error: 'Enter a name of 1 to 24 characters.' })
    }
    expect((renameServer(l, 'id2', 'x'.repeat(24)) as ServerList).servers[1]?.label).toHaveLength(24)
  })

  it('moveServer puts a server at an index', () => {
    const l = list(vps(1), vps(2), vps(3))
    expect(moveServer(l, 'id3', 0).servers.map((s) => s.id)).toEqual(['id3', 'id1', 'id2'])
    expect(moveServer(l, 'id1', 99).servers.map((s) => s.id)).toEqual(['id2', 'id3', 'id1'])
    expect(moveServer(l, 'id2', -4).servers.map((s) => s.id)).toEqual(['id2', 'id1', 'id3'])
    expect(moveServer(l, 'nope', 0)).toBe(l)
  })

  it('removeServer moves selected', () => {
    const l = { ...list(vps(1), vps(2), vps(3)), selected: 'id2' }
    expect(removeServer(l, 'id3').selected).toBe('id2')
    expect(removeServer(l, 'id2')).toMatchObject({ selected: 'id1' })
    const one = removeServer(list(vps(1)), 'id1')
    expect(one).toEqual({ servers: [], selected: null })
  })

  it('selectServer ignores an unknown id', () => {
    const l = list(vps(1), vps(2))
    expect(selectServer(l, 'id2').selected).toBe('id2')
    expect(selectServer(l, 'nope')).toBe(l)
  })

  it('serverOrigin', () => {
    expect(serverOrigin({ kind: 'local', port: 5000 })).toBe('http://127.0.0.1:5000')
    expect(serverOrigin({ kind: 'vps', url: 'https://a.example.com' })).toBe('https://a.example.com')
  })

  it('loopback http is kept only when allowed', () => {
    saveServerList(file, { servers: [{ id: 'dev', label: 'Dev', kind: 'vps', url: 'http://127.0.0.1:8080' }], selected: 'dev' })
    expect(loadServerList(file).servers).toEqual([])
    expect(loadServerList(file, { allowLoopbackHttp: true }).servers).toHaveLength(1)
  })
})

describe('server manager calls', () => {
  const two: ServerList = {
    servers: [
      { id: 'aaaaaaaa', label: 'This PC', kind: 'local', port: 4318 },
      { id: 'bbbbbbbb', label: 'Mac', kind: 'vps', url: 'https://zumibot-mac.example.net' }
    ],
    selected: 'bbbbbbbb'
  }

  it('lists every server with its origin, home on the first only', () => {
    expect(managerRows(two)).toEqual({
      servers: [
        { id: 'aaaaaaaa', label: 'This PC', origin: 'http://127.0.0.1:4318', kind: 'local', home: true },
        { id: 'bbbbbbbb', label: 'Mac', origin: 'https://zumibot-mac.example.net', kind: 'vps', home: false }
      ],
      selected: 'bbbbbbbb'
    })
    expect(managerRows({ servers: [], selected: null })).toEqual({ servers: [], selected: null })
  })

  it('knows only a string id that is in the list', () => {
    expect(knownServer(two, 'bbbbbbbb')?.label).toBe('Mac')
    expect(knownServer(two, 'cccccccc')).toBeNull()
    expect(knownServer(two, 1)).toBeNull()
    expect(knownServer(two, null)).toBeNull()
    expect(knownServer(two, { id: 'aaaaaaaa' })).toBeNull()
  })

  it('takes a non-negative integer as the move target, and leaves clamping past the end to moveServer', () => {
    expect(moveTarget(0)).toBe(0)
    expect(moveTarget(8)).toBe(8)
    expect(moveTarget(99)).toBe(99)
    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '1', null, undefined, {}]) expect(moveTarget(bad)).toBeNull()
    expect(moveServer(two, 'aaaaaaaa', 99).servers.map((s) => s.id)).toEqual(['bbbbbbbb', 'aaaaaaaa'])
  })

  it('plans the views: new servers to make, gone servers to drop', () => {
    expect(planViews(['aaaaaaaa', 'bbbbbbbb'], two.servers)).toEqual({ add: [], drop: [] })
    const moved = moveServer(two, 'bbbbbbbb', 0)
    expect(planViews(['aaaaaaaa', 'bbbbbbbb'], moved.servers)).toEqual({ add: [], drop: [] })
    expect(planViews(['aaaaaaaa'], two.servers)).toEqual({ add: ['bbbbbbbb'], drop: [] })
    expect(planViews(['aaaaaaaa', 'bbbbbbbb'], removeServer(two, 'aaaaaaaa').servers)).toEqual({ add: [], drop: ['aaaaaaaa'] })
    expect(planViews(['bbbbbbbb'], [])).toEqual({ add: [], drop: ['bbbbbbbb'] })
  })
})
