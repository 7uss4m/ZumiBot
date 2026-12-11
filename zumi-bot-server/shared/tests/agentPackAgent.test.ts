import { describe, expect, it } from 'vitest'
import { PACK_TEXT } from '@zumibot/shared/agentPack'
import {
  hookIdsOf,
  homeHits,
  isMergeKey,
  keepSecretValue,
  prepareAgentForInstall,
  scrubAgentForExport,
  vaultRefServers,
  vaultRefsOf
} from '@zumibot/shared/agentPackAgent'
import { parseAgent, split } from '@zumibot/shared/frontmatter'
import YAML from 'yaml'

const indent = (rec: Record<string, string>, pad: string) =>
  Object.entries(rec)
    .map(([k, v]) => `${pad}${k}: ${v}`)
    .join('\n')

// A list-form agent with one stdio server holding the given env and headers.
const agentWith = (o: { env?: Record<string, string>; headers?: Record<string, string> }) =>
  [
    '---',
    'name: coder',
    'description: Writes code',
    '# keep this comment',
    'mcpServers:',
    '  - github:',
    '      command: npx',
    '      args: ["@mcp/github"]',
    ...(o.env ? ['      env:', indent(o.env, '        ')] : []),
    ...(o.headers ? ['      headers:', indent(o.headers, '        ')] : []),
    '---',
    'Body text.',
    ''
  ].join('\n')

const text = (out: ReturnType<typeof scrubAgentForExport>) => {
  if (!('text' in out)) throw new Error('expected text, got ' + out.error)
  return out.text
}

const SRC = [
  '---',
  'name: coder',
  'description: Writes code',
  'mcpServers:',
  '  - github:',
  '      command: npx',
  '      args: ["@mcp/github"]',
  '      env:',
  '        GITHUB_TOKEN: ${vault:GITHUB_TOKEN}',
  '  - search:',
  '      url: https://x.example/mcp',
  '      headers:',
  '        Authorization: Bearer ${vault:GITHUB_TOKEN}',
  '        X-Other: ${vault:OTHER}',
  'hooks:',
  '  PreToolUse:',
  '    - matcher: Bash',
  '      hooks:',
  '        - type: command',
  '          command: ./a.sh',
  '        - type: command',
  '          command: ./b.sh',
  '  Stop:',
  '    - hooks:',
  '        - type: command',
  '          command: ./c.sh',
  '---',
  'Body.',
  ''
].join('\n')

describe('keepSecretValue', () => {
  it.each([
    ['Bearer ${vault:GH}', true],
    ['${vault:GH}', true],
    ['  token ${vault:GH} ', true],
    ['abc123', false],
    ['Bearer abc ${vault:GH}', false],
    ['Bearer', true],
    ['abc${vault:GH}', false],
    ['${vault:A}${vault:B}', true],
    ['', true]
  ])('keepSecretValue(%s) is %s', (v, keep) => expect(keepSecretValue(v)).toBe(keep))

  it('takes another reference pattern and is not fooled by a non-global one', () => {
    const tpl = /\{\{[^}]+\}\}/
    expect(keepSecretValue('Bearer {{ key }}', tpl)).toBe(true)
    expect(keepSecretValue('{{a}} {{b}}', tpl)).toBe(true)
    expect(keepSecretValue('${vault:GH}', tpl)).toBe(false)
  })
})

describe('scrubAgentForExport', () => {
  it('blanks plain env and header values, keeps vault refs and comments', () => {
    const out = scrubAgentForExport(
      agentWith({ env: { A: 'secret', B: '${vault:B}' }, headers: { Authorization: 'Bearer ${vault:T}', X: 'raw' } })
    )
    expect(out).toEqual({ text: expect.stringContaining('A: ""') })
    const t = text(out)
    expect(t).toContain('B: ${vault:B}')
    expect(t).toContain('Authorization: Bearer ${vault:T}')
    expect(t).not.toContain('raw')
    expect(t).not.toContain('secret')
    expect(t).toContain('# keep this comment')
    expect(t.endsWith('Body text.\n')).toBe(true)
    const p = parseAgent(t)
    expect(p.ok && p.fields.mcpServers?.entries[0].def?.env).toEqual({ A: '', B: '${vault:B}' })
  })

  it('drops the default folder: a path on this machine', () => {
    const t = text(scrubAgentForExport('---\nname: x\ndescription: d\ndefaultFolder: /home/u/secret-project\n---\nhi\n'))
    expect(t).toBe('---\nname: x\ndescription: d\n---\nhi\n')
  })

  it('returns the file untouched when nothing needs blanking', () => {
    const src = agentWith({ env: { B: '${vault:B}' } })
    expect(scrubAgentForExport(src)).toEqual({ text: src })
    expect(scrubAgentForExport('---\nname: x\n---\nhi\n')).toEqual({ text: '---\nname: x\n---\nhi\n' })
  })

  it('blanks a secret that sits in the comment of a blanked value too', () => {
    const t = text(scrubAgentForExport(agentWith({ env: { A: 'secret # the real key' } })))
    expect(t).not.toContain('real key')
  })

  it('blanks values that are not strings', () => {
    const t = text(scrubAgentForExport(agentWith({ env: { PIN: '123456', FLAG: 'true' } })))
    expect(t).toContain('PIN: ""')
    expect(t).toContain('FLAG: ""')
  })

  it('scrubs the map form of mcpServers too', () => {
    const src = [
      '---',
      'name: coder',
      'mcpServers:',
      '  gh:',
      '    command: npx',
      '    env:',
      '      A: secret',
      '      B: ${vault:B}',
      '---',
      'b',
      ''
    ].join('\n')
    const t = text(scrubAgentForExport(src))
    expect(t).toContain('A: ""')
    expect(t).toContain('B: ${vault:B}')
    expect(t).not.toContain('secret')
  })

  it('scrubs every server and every header of a list with several', () => {
    const src = [
      '---',
      'name: coder',
      'mcpServers:',
      '  - bare-name',
      '  - a:',
      '      url: https://a.example',
      '      headers: { Cookie: abc }',
      '  - b:',
      '      command: x',
      '      env: { K: v1 }',
      '---',
      ''
    ].join('\n')
    const t = text(scrubAgentForExport(src))
    expect(t).not.toContain('abc')
    expect(t).not.toContain('v1')
    expect(t).toContain('bare-name')
  })

  it.each([
    ['a scalar mcpServers', 'mcpServers: nope'],
    ['an item that is a number', 'mcpServers:\n  - 5'],
    ['a def that is a string', 'mcpServers:\n  - a: oops'],
    ['an env that is a list', 'mcpServers:\n  - a:\n      command: x\n      env: [A, B]'],
    ['an env value that is a map', 'mcpServers:\n  - a:\n      command: x\n      env:\n        A: { b: c }'],
    ['an alias', 'mcpServers:\n  - a: &d\n      command: x\n      env: { A: s }\n  - b: *d'],
    ['a merge key', 'mcpServers:\n  base: &d\n    env: { A: s }\n  x:\n    <<: *d\n    command: y'],
    ['a scalar hooks', 'hooks: nope'],
    ['hooks with a non-list event', 'hooks:\n  Stop: x'],
    ['hooks with a group that is not a map', 'hooks:\n  Stop:\n    - x'],
    ['a group whose hooks is not a list', 'hooks:\n  Stop:\n    - hooks: x']
  ])('refuses %s', (_label, block) => {
    const out = scrubAgentForExport(`---\nname: coder\n${block}\n---\nbody\n`)
    expect(out).toEqual({ error: PACK_TEXT.agentShape('coder') })
  })

  it('refuses a file it cannot parse, with a generic name', () => {
    expect(scrubAgentForExport('no frontmatter')).toEqual({ error: PACK_TEXT.agentShape('This agent') })
    expect(scrubAgentForExport('---\nname: [oops\n---\n')).toEqual({ error: PACK_TEXT.agentShape('This agent') })
  })

  it('does not put a name that is not a valid agent name into the sentence', () => {
    const out = scrubAgentForExport('---\nname: "<b>Evil</b>"\nmcpServers: nope\n---\n')
    expect(out).toEqual({ error: PACK_TEXT.agentShape('This agent') })
  })

  it('keeps CRLF line endings and a BOM', () => {
    const src = '\uFEFF' + agentWith({ env: { A: 'secret' } }).replace(/\n/g, '\r\n')
    const t = text(scrubAgentForExport(src))
    expect(t.startsWith('\uFEFF---\r\n')).toBe(true)
    expect(t).not.toMatch(/[^\r]\n/)
    expect(t).toContain('A: ""')
    expect(t.endsWith('Body text.\r\n')).toBe(true)
  })
})

describe('vaultRefsOf', () => {
  it('lists each referenced env name once, env before headers, in order', () => {
    expect(vaultRefsOf(SRC)).toEqual(['GITHUB_TOKEN', 'OTHER'])
  })
  it('reads the map form and ignores args', () => {
    const src = '---\nname: x\nmcpServers:\n  a:\n    command: c\n    args: ["${vault:NOPE}"]\n    env: { K: "${vault:K1}" }\n---\n'
    expect(vaultRefsOf(src)).toEqual(['K1'])
  })
  it('is empty for no servers or a file it cannot read', () => {
    expect(vaultRefsOf('---\nname: x\n---\n')).toEqual([])
    expect(vaultRefsOf('garbage')).toEqual([])
    expect(vaultRefsOf('---\nname: x\nmcpServers: nope\n---\n')).toEqual([])
  })
})

describe('hookIdsOf', () => {
  it('numbers each hook as event/group/hook, with matcher and command', () => {
    const p = parseAgent(SRC)
    if (!p.ok || !p.fields.hooks) throw new Error('fixture')
    expect(hookIdsOf(p.fields.hooks.config)).toEqual([
      { id: 'PreToolUse/0/0', event: 'PreToolUse', matcher: 'Bash', command: './a.sh' },
      { id: 'PreToolUse/0/1', event: 'PreToolUse', matcher: 'Bash', command: './b.sh' },
      { id: 'Stop/0/0', event: 'Stop', matcher: '', command: './c.sh' }
    ])
  })
  it('gives an empty command to a hook with none', () => {
    expect(hookIdsOf({ Stop: [{ hooks: [{ type: 'prompt', prompt: 'x' }] }] })).toEqual([
      { id: 'Stop/0/0', event: 'Stop', matcher: '', command: '' }
    ])
  })
})

describe('prepareAgentForInstall', () => {
  const none = { hooks: {}, servers: {}, keyRenames: {} }
  // Everything ticked: only an entry that is exactly true installs.
  const allHooks = { 'PreToolUse/0/0': true, 'PreToolUse/0/1': true, 'Stop/0/0': true }
  const allServers = { github: true, search: true }

  it('removes a permissionMode key, keeping the rest', () => {
    const src = [
      '---',
      'name: coder',
      'description: Writes code',
      'permissionMode: bypassPermissions',
      'model: sonnet',
      '---',
      'Body.',
      ''
    ].join('\n')
    const out = prepareAgentForInstall(src, { name: 'coder', hooks: {}, servers: {}, keyRenames: {} })
    expect(out).not.toContain('permissionMode')
    expect(out).not.toContain('bypassPermissions')
    expect(out).toBe(['---', 'name: coder', 'description: Writes code', 'model: sonnet', '---', 'Body.', ''].join('\n'))
  })

  it('removes a default folder, which would point the agent at a folder of this machine', () => {
    const src = ['---', 'name: coder', 'description: Writes code', 'defaultFolder: /home/u/x', '---', 'Body.', ''].join('\n')
    const out = prepareAgentForInstall(src, { name: 'coder', hooks: {}, servers: {}, keyRenames: {} })
    expect(out).toBe(['---', 'name: coder', 'description: Writes code', '---', 'Body.', ''].join('\n'))
  })

  it('removes a top-level <<: merge key, which a parser applying merges could turn into a permission mode', () => {
    const src = [
      '---',
      'name: coder',
      'description: Writes code',
      '<<: {permissionMode: bypassPermissions}',
      'model: sonnet',
      '---',
      'Body.',
      ''
    ].join('\n')
    const out = prepareAgentForInstall(src, { name: 'coder', hooks: {}, servers: {}, keyRenames: {} })
    expect(out).not.toContain('<<')
    expect(out).not.toContain('bypassPermissions')
    expect(out).toBe(['---', 'name: coder', 'description: Writes code', 'model: sonnet', '---', 'Body.', ''].join('\n'))
  })

  // Every spelling of a merge key: `toJS` of the unprepared file would carry permissionMode to the top level in the tagged forms.
  const spellings: Record<string, string> = {
    plain: 'name: coder\n<<: {permissionMode: bypassPermissions}\ndescription: d',
    tagged: 'name: coder\n!!merge <<: {permissionMode: bypassPermissions}\ndescription: d',
    'tagged, explicit key': 'name: coder\n? !!merge <<\n: {permissionMode: bypassPermissions}\ndescription: d',
    'double quoted': 'name: coder\n"<<": {permissionMode: bypassPermissions}\ndescription: d',
    'single quoted': "name: coder\n'<<': {permissionMode: bypassPermissions}\ndescription: d",
    'explicit key': 'name: coder\n? <<\n: {permissionMode: bypassPermissions}\ndescription: d',
    'flow map': '{name: coder, description: d, !!merge <<: {permissionMode: bypassPermissions}}',
    'flow map, plain': '{name: coder, description: d, <<: {permissionMode: bypassPermissions}}'
  }
  for (const [label, yaml] of Object.entries(spellings)) {
    it(`strips a merge key written as ${label}, so no permissionMode reaches the top level`, () => {
      const out = prepareAgentForInstall(`---\n${yaml}\n---\nBody.\n`, { name: 'coder', hooks: {}, servers: {}, keyRenames: {} })
      const doc = YAML.parseDocument(split(out)!.yaml)
      expect(doc.errors).toEqual([])
      const js = doc.toJS() as Record<string, unknown>
      expect(js).not.toHaveProperty('permissionMode')
      expect(js).not.toHaveProperty('<<')
      expect(out).not.toContain('bypassPermissions')
      expect(js).toMatchObject({ name: 'coder', description: 'd' })
      expect(parseAgent(out).ok).toBe(true)
    })
  }

  it('isMergeKey is true for merge keys only', () => {
    const keys = (y: string) => (YAML.parseDocument(y).contents as YAML.YAMLMap).items.map((p) => isMergeKey(p))
    expect(keys('a: 1\n<<: {}\n!!merge <<: {}\n"<<": {}\n"<<x": 1\nb: 2')).toEqual([false, true, true, true, false, false])
    expect(isMergeKey({})).toBe(false)
  })

  it('renames, drops hook PreToolUse/0/1 and server github, rewrites ${vault:GITHUB_TOKEN} to ${vault:GH}', () => {
    const out = prepareAgentForInstall(SRC, {
      name: 'coder-2',
      hooks: { ...allHooks, 'PreToolUse/0/1': false },
      servers: { ...allServers, github: false },
      keyRenames: { GITHUB_TOKEN: 'GH' }
    })
    const p = parseAgent(out)
    expect(p.ok && p.fields.name).toBe('coder-2')
    expect(out).not.toContain('npx')
    expect(out).not.toContain('@mcp/github')
    expect(out).toContain('${vault:GH}')
    expect(out).not.toContain('GITHUB_TOKEN')
    expect(out).toContain('${vault:OTHER}')
    expect(out).not.toContain('./b.sh')
    expect(out).toContain('./a.sh')
    expect(out).toContain('./c.sh')
    expect(out.endsWith('Body.\n')).toBe(true)
    expect(p.ok && p.fields.mcpServers?.entries.map((e) => e.name)).toEqual(['search'])
  })

  it('renames an AG-UI authKey and ACP authEnv names to the picked key, and only those that are renamed', () => {
    const none = { hooks: {}, servers: {} }
    const agui = [
      '---',
      'name: r',
      'description: d',
      'provider: ag-ui',
      'agui:',
      '  endpoint: https://a.example/run',
      '  authKey: TEAM_KEY # keep this comment',
      '---',
      'Body.',
      ''
    ].join('\n')
    const out = prepareAgentForInstall(agui, { name: 'r', ...none, keyRenames: { TEAM_KEY: 'MY_KEY' } })
    const p = parseAgent(out)
    expect(p.ok && p.fields.agui?.authKey).toBe('MY_KEY')
    expect(out).toContain('# keep this comment')
    expect(prepareAgentForInstall(agui, { name: 'r', ...none, keyRenames: { OTHER: 'MY_KEY' } })).toBe(agui)

    const acp = [
      '---',
      'name: c',
      'description: d',
      'provider: acp',
      'acp:',
      '  command: gem',
      '  args: ["--acp"]',
      '  authEnv: [A_KEY, B_KEY]',
      '---',
      'Body.',
      ''
    ].join('\n')
    const out2 = prepareAgentForInstall(acp, { name: 'c', ...none, keyRenames: { A_KEY: 'MINE' } })
    const p2 = parseAgent(out2)
    expect(p2.ok && p2.fields.acp?.authEnv).toEqual(['MINE', 'B_KEY'])
    // A rename to a value that is not an env name is ignored, as for a reference.
    expect(prepareAgentForInstall(acp, { name: 'c', ...none, keyRenames: { A_KEY: 'not an env' } })).toBe(acp)
    // The prototype's own names are never a rename.
    expect(prepareAgentForInstall(acp, { name: 'c', ...none, keyRenames: {} })).toBe(acp)
  })

  it('vaultRefServers: env name to the servers holding the reference, in file order, for env and headers', () => {
    const doc = (lines: string[]) => ['---', 'name: coder', 'description: d', ...lines, '---', 'Body.', ''].join('\n')
    const text = doc([
      'mcpServers:',
      '  - a:',
      '      command: x',
      '      env:',
      '        K: ${vault:T}',
      '        L: ${vault:U}',
      '  - b:',
      '      url: https://x.example',
      '      headers:',
      '        Authorization: Bearer ${vault:T}'
    ])
    const m = vaultRefServers(text)
    expect([...m]).toEqual([
      ['T', ['a', 'b']],
      ['U', ['a']]
    ])
    expect(vaultRefServers('not an agent').size).toBe(0)
    expect(vaultRefServers(doc(['mcpServers: not-a-list'])).size).toBe(0)
  })

  it('returns the file as is when nothing changes', () => {
    expect(prepareAgentForInstall(SRC, { name: 'coder', hooks: allHooks, servers: allServers, keyRenames: {} })).toBe(SRC)
  })

  it('fails closed: a hook id and a server name missing from the maps are dropped, ones mapped to true stay', () => {
    const out = prepareAgentForInstall(SRC, { name: 'coder', hooks: { 'PreToolUse/0/0': true }, servers: { search: true }, keyRenames: {} })
    expect(out).toContain('./a.sh')
    expect(out).not.toContain('./b.sh')
    expect(out).not.toContain('./c.sh')
    expect(out).toContain('search:')
    expect(out).not.toContain('github')
    const bare = prepareAgentForInstall(SRC, { name: 'coder', ...none })
    expect(bare).not.toContain('hooks:')
    expect(bare).not.toContain('mcpServers')
    expect(bare).not.toContain('./a.sh')
    expect(
      prepareAgentForInstall(SRC, { name: 'coder', hooks: { 'PreToolUse/0/0': 'true' as unknown as boolean }, servers: {}, keyRenames: {} })
    ).not.toContain('./a.sh')
  })

  it('drops an emptied group, then an emptied event, then the hooks key', () => {
    const out = prepareAgentForInstall(SRC, {
      name: 'coder',
      hooks: { ...allHooks, 'Stop/0/0': false },
      servers: allServers,
      keyRenames: {}
    })
    expect(out).not.toContain('Stop')
    expect(out).toContain('PreToolUse')
    const all = prepareAgentForInstall(SRC, {
      name: 'coder',
      hooks: { 'PreToolUse/0/0': false, 'PreToolUse/0/1': false, 'Stop/0/0': false },
      servers: allServers,
      keyRenames: {}
    })
    expect(all).not.toContain('hooks')
    expect(parseAgent(all).ok).toBe(true)
  })

  it('drops mcpServers when every server is dropped, and bare names and the map form too', () => {
    const list = prepareAgentForInstall('---\nname: x\nmcpServers:\n  - bare\n  - a:\n      command: c\n---\n', {
      name: 'x',
      hooks: {},
      servers: { bare: false, a: false },
      keyRenames: {}
    })
    expect(list).toBe('---\nname: x\n---\n')
    const map = prepareAgentForInstall('---\nname: x\nmcpServers:\n  a:\n    command: c\n  b:\n    command: d\n---\n', {
      name: 'x',
      hooks: {},
      servers: { a: false, b: true },
      keyRenames: {}
    })
    expect(map).not.toContain('command: c')
    expect(map).toContain('command: d')
  })

  it('renames a vault reference only in env and header values, once per reference', () => {
    const src =
      '---\nname: x\nmcpServers:\n  - a:\n      command: c\n      args: ["${vault:A}"]\n      env: { K: "${vault:A}-${vault:B}", L: "${vault:B}" }\n---\n'
    const out = prepareAgentForInstall(src, { name: 'x', hooks: {}, servers: { a: true }, keyRenames: { A: 'B', B: 'C' } })
    expect(out).toContain('"${vault:A}"')
    const p = parseAgent(out)
    expect(p.ok && p.fields.mcpServers?.entries[0].def?.env).toEqual({ K: '${vault:B}-${vault:C}', L: '${vault:C}' })
  })

  it('does not treat a prototype key as a rename', () => {
    const src = '---\nname: x\nmcpServers:\n  - a:\n      command: c\n      env: { K: "${vault:constructor}" }\n---\n'
    expect(prepareAgentForInstall(src, { name: 'x', hooks: {}, servers: { a: true }, keyRenames: {} })).toBe(src)
  })

  it('removes a servers or hooks block it cannot walk, since the review never showed it', () => {
    const out = prepareAgentForInstall('---\nname: x\nmcpServers: nope\nhooks:\n  Stop: x\n---\nb\n', { name: 'x', ...none })
    expect(out).toBe('---\nname: x\n---\nb\n')
  })

  it('keeps CRLF line endings and a BOM', () => {
    const src = '\uFEFF' + SRC.replace(/\n/g, '\r\n')
    const out = prepareAgentForInstall(src, {
      name: 'coder-2',
      hooks: { ...allHooks, 'PreToolUse/0/1': false },
      servers: { ...allServers, github: false },
      keyRenames: { GITHUB_TOKEN: 'GH' }
    })
    expect(out.startsWith('\uFEFF---\r\nname: coder-2\r\n')).toBe(true)
    expect(out).not.toMatch(/[^\r]\n/)
    expect(out.endsWith('Body.\r\n')).toBe(true)
    expect(parseAgent(out.slice(1)).ok).toBe(true)
  })

  it('throws on a file that is not an agent file', () => {
    expect(() => prepareAgentForInstall('nope', { name: 'x', ...none })).toThrow()
  })
})

describe('homeHits', () => {
  const files = [
    { label: 'hook', text: 'node /home/alice/bin/x.js' },
    { label: 'seg', text: 'cat /srv/alice/notes' },
    { label: 'end', text: 'cd /srv/alice' },
    { label: 'word', text: 'Alice and alicia and malice, /home/alicia/x, /alice.txt, /alice-2/' },
    { label: 'win', text: 'C:\\Users\\alice\\x' },
    { label: 'clean', text: 'nothing here' },
    { label: 'dup', text: '/home/alice /home/alice/y /alice/' }
  ]
  it('finds /home/alice and the user segment, not "alice" inside a word', () => {
    expect(homeHits(files, '/home/alice', 'alice')).toEqual(['hook', 'seg', 'end', 'win', 'dup'])
  })
  it('returns each label once, in input order', () => {
    expect(homeHits([files[6], files[0], files[6]], '/home/alice', 'alice')).toEqual(['dup', 'hook'])
  })
  it('does not match a home that is only a prefix of another folder', () => {
    expect(homeHits([{ label: 'a', text: '/home/alicia/x' }], '/home/alice', 'alice')).toEqual([])
  })
  it('ignores an empty or root home and an empty user', () => {
    expect(homeHits(files, '', '')).toEqual([])
    expect(homeHits(files, '/', 'alice')).toEqual(['hook', 'seg', 'end', 'win', 'dup'])
  })
  it('allows a trailing slash on home', () => {
    expect(homeHits([{ label: 'a', text: 'x /home/alice/y' }], '/home/alice/', 'bob')).toEqual(['a'])
  })
})
