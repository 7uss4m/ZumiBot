// Agent packs: the agent file side of export (scrub, list) and install (prepare), plus the home-path scan. Pure, no `node:` imports.
// Edits go through the `yaml` document API, so comments, key order and the body survive; a file nothing changes is returned as is.
import YAML from 'yaml'
import { PACK_TEXT } from './agentPack'
import { VAULT_REF_PATTERN, type HooksConfig } from './extensions'
import { NAME_PATTERN, split } from './frontmatter'

const SCHEME_ONLY = /^\s*(?:bearer|token|basic|bot)?\s*$/i
const NEUTRAL_NAME = 'This agent'

/** A fresh global copy of a pattern, so a caller's pattern keeps no `lastIndex` state and a non-global one still hits every reference. */
const globalOf = (re: RegExp): RegExp => new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g')

/**
 * True when the value, once every reference is removed, is empty or a single auth scheme word (`Bearer ${vault:GH}`).
 * Anything else may be a literal secret. Workflows pass `/\{\{[^}]+\}\}/g` for their own placeholders.
 */
export function keepSecretValue(value: string, templates: RegExp = VAULT_REF_PATTERN): boolean {
  return SCHEME_ONLY.test(value.replace(globalOf(templates), ''))
}

/**
 * A pair whose key is a YAML merge key: the plain `<<`, quoted or in `? <<` form, or `!!merge <<`, which the parser reads as a
 * symbol with the merge tag (so `doc.has('<<')` misses it, though `toJS` merges its value into the map).
 */
export function isMergeKey(pair: { key?: unknown }): boolean {
  const k = pair.key
  if (!YAML.isScalar(k)) return false
  return k.value === '<<' || typeof k.value === 'symbol' || k.tag === 'tag:yaml.org,2002:merge'
}

// ---- Reading an agent file as a document ----

interface Opened {
  bom: string
  eol: string
  /** The opening `---` line and the closing one, verbatim. */
  open: string
  close: string
  doc: YAML.Document.Parsed
  body: string
}

function openAgent(text: string): Opened | null {
  // `split` wants the `---` at index 0, so a BOM is set aside and put back.
  const bom = text.startsWith('﻿') ? '﻿' : ''
  const s = split(text.slice(bom.length))
  if (!s) return null
  const doc = YAML.parseDocument(s.yaml)
  if (doc.errors.length > 0 || !YAML.isMap(doc.contents)) return null
  const close = /---[ \t]*(?:\r?\n)?$/.exec(s.head)
  if (!close) return null
  return {
    bom,
    eol: s.head.includes('\r\n') ? '\r\n' : '\n',
    open: s.head.slice(0, s.head.indexOf('\n') + 1),
    close: close[0],
    doc,
    body: s.body
  }
}

// lineWidth 0: a long description is never re-folded, so an edit elsewhere leaves it as it was.
const write = (o: Opened): string => o.bom + o.open + o.doc.toString({ lineWidth: 0 }).replace(/\n/g, o.eol) + o.close + o.body

const hasAlias = (node: unknown): boolean => {
  let found = false
  YAML.visit(node as YAML.Node, {
    Alias() {
      found = true
      return YAML.visit.BREAK
    }
  })
  return found
}

const nameOf = (doc: YAML.Document.Parsed): string => {
  const n = doc.get('name')
  return typeof n === 'string' && NAME_PATTERN.test(n) ? n : NEUTRAL_NAME
}

const isEmpty = (node: unknown): boolean => node === undefined || node === null || (YAML.isScalar(node) && node.value === null)
const keyOf = (p: YAML.Pair): string | null => (YAML.isScalar(p.key) && p.key.value !== null ? String(p.key.value) : null)

// ---- mcpServers ----

interface OwnServer {
  name: string
  /** Null for a bare name or a server with no definition. */
  def: YAML.YAMLMap | null
}

// The servers of either form, or null when any part is a shape the walk cannot follow or an alias hides something from it.
function serversOf(doc: YAML.Document.Parsed): OwnServer[] | null {
  const node = doc.get('mcpServers', true)
  if (isEmpty(node)) return []
  if (hasAlias(node)) return null
  const out: OwnServer[] = []
  const pairs = (m: YAML.YAMLMap): boolean => {
    for (const p of m.items) {
      const name = keyOf(p)
      if (name === null) return false
      if (YAML.isMap(p.value)) out.push({ name, def: p.value })
      else if (isEmpty(p.value)) out.push({ name, def: null })
      else return false
    }
    return true
  }
  if (YAML.isMap(node)) return pairs(node) ? out : null
  if (!YAML.isSeq(node)) return null
  for (const item of node.items) {
    if (YAML.isScalar(item) && typeof item.value === 'string') out.push({ name: item.value, def: null })
    else if (!YAML.isMap(item) || !pairs(item)) return null
  }
  return out
}

// The scalar nodes of every env and header value, or null when one of those blocks is not a map of plain values.
function secretNodes(servers: OwnServer[]): YAML.Scalar[] | null {
  const out: YAML.Scalar[] = []
  for (const { def } of servers) {
    if (!def) continue
    for (const key of ['env', 'headers']) {
      const block = def.get(key, true)
      if (isEmpty(block)) continue
      if (!YAML.isMap(block)) return null
      for (const p of block.items) {
        if (!YAML.isScalar(p.value)) return null
        out.push(p.value)
      }
    }
  }
  return out
}

// ---- hooks ----

interface OwnHook {
  event: string
  matcher: string
  command: string
  group: YAML.YAMLMap
  /** Where the group sits in its event's list, and the hook in its group's list, as stored. */
  g: number
  h: number
}

// The hooks in stored order, or null when the block is not a map of lists of groups of lists of maps.
function hooksOf(doc: YAML.Document.Parsed): OwnHook[] | null {
  const node = doc.get('hooks', true)
  if (isEmpty(node)) return []
  if (hasAlias(node) || !YAML.isMap(node)) return null
  const out: OwnHook[] = []
  for (const p of node.items) {
    const event = keyOf(p)
    if (event === null || !YAML.isSeq(p.value)) return null
    for (const [g, group] of p.value.items.entries()) {
      if (!YAML.isMap(group)) return null
      const list = group.get('hooks', true)
      if (!YAML.isSeq(list)) return null
      const matcher = group.get('matcher')
      for (const [h, hook] of list.items.entries()) {
        if (!YAML.isMap(hook)) return null
        const command = hook.get('command')
        out.push({
          event,
          matcher: typeof matcher === 'string' ? matcher : '',
          command: typeof command === 'string' ? command : '',
          group,
          g,
          h
        })
      }
    }
  }
  return out
}

// ---- Export ----

/** The agent's default folder (frontmatter.ts): neither exported nor installed. */
export const LOCAL_FOLDER_KEY = 'defaultFolder'

/**
 * Blanks every `env` and `headers` value of `mcpServers` that `keepSecretValue` refuses, keeping a reference such as
 * `Bearer ${vault:GH}`. Refuses (a `PACK_TEXT` sentence, never a value) when `mcpServers` or `hooks` is a shape it cannot
 * walk, rather than ship a file it could not vouch for.
 */
export function scrubAgentForExport(text: string): { text: string } | { error: string } {
  const o = openAgent(text)
  if (!o) return { error: PACK_TEXT.agentShape(NEUTRAL_NAME) }
  const servers = serversOf(o.doc)
  const secrets = servers && secretNodes(servers)
  if (!secrets || hooksOf(o.doc) === null) return { error: PACK_TEXT.agentShape(nameOf(o.doc)) }
  let changed = false
  // A folder on this machine: it means nothing on another one, and it names the user's own paths.
  if (o.doc.has(LOCAL_FOLDER_KEY)) {
    o.doc.delete(LOCAL_FOLDER_KEY)
    changed = true
  }
  for (const s of secrets) {
    if (s.value === null || keepSecretValue(String(s.value))) continue
    s.value = ''
    s.type = 'QUOTE_DOUBLE'
    // A trailing comment may say what the value was.
    s.comment = s.commentBefore = undefined
    changed = true
  }
  return { text: changed ? write(o) : text }
}

/** Env names referenced by `${vault:NAME}` in the env and header values of `mcpServers`, each once, in order. Empty for a file it cannot read. */
export function vaultRefsOf(text: string): string[] {
  const o = openAgent(text)
  const servers = o && serversOf(o.doc)
  const secrets = servers && secretNodes(servers)
  if (!secrets) return []
  const seen = new Set<string>()
  for (const s of secrets) if (typeof s.value === 'string') for (const m of s.value.matchAll(globalOf(VAULT_REF_PATTERN))) seen.add(m[1])
  return [...seen]
}

/**
 * Where each `${vault:NAME}` reference sits: env name → the names of the agent's own MCP servers whose env or headers hold it, in
 * file order. Empty for a file it cannot read (nothing is installed from an unreadable block).
 */
export function vaultRefServers(text: string): Map<string, string[]> {
  const out = new Map<string, string[]>()
  const o = openAgent(text)
  const servers = o && serversOf(o.doc)
  if (!servers || !secretNodes(servers)) return out
  for (const { name, def } of servers) {
    if (!def) continue
    for (const key of ['env', 'headers']) {
      const block = def.get(key, true)
      if (!YAML.isMap(block)) continue
      for (const p of block.items) {
        if (!YAML.isScalar(p.value) || typeof p.value.value !== 'string') continue
        for (const m of p.value.value.matchAll(globalOf(VAULT_REF_PATTERN))) {
          const list = out.get(m[1]) ?? []
          if (!list.includes(name)) list.push(name)
          out.set(m[1], list)
        }
      }
    }
  }
  return out
}

/** Every hook of a parsed config with the id the install form ticks by: `<event>/<group index>/<hook index>`, as stored. */
export function hookIdsOf(hooks: HooksConfig): { id: string; event: string; matcher: string; command: string }[] {
  return Object.entries(hooks).flatMap(([event, groups]) =>
    groups.flatMap((group, g) =>
      group.hooks.map((hook, h) => {
        const command = (hook as { command?: unknown }).command
        return { id: `${event}/${g}/${h}`, event, matcher: group.matcher ?? '', command: typeof command === 'string' ? command : '' }
      })
    )
  )
}

// ---- Install ----

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

/**
 * The pack's agent file as it is written on install: named `o.name`, without the hooks and servers the user unticked
 * (fail closed: only an entry that is exactly `true` stays, since hooks and servers run code and only what the review listed
 * may install), with `${vault:OLD}` renamed to `${vault:NEW}` in the kept servers' env and header values, and an AG-UI `authKey` or
 * ACP `authEnv` name renamed the same way. An emptied group, event, or block goes too. A `mcpServers` or `hooks` block the walk cannot
 * follow is removed: the review never listed it, and nothing unseen is installed. Throws on text that is not an agent file.
 */
export function prepareAgentForInstall(
  text: string,
  o: { name: string; hooks: Record<string, boolean>; servers: Record<string, boolean>; keyRenames: Record<string, string> }
): string {
  const f = openAgent(text)
  if (!f) throw new Error('Not an agent file')
  const { doc } = f
  let changed = false
  if (doc.get('name') !== o.name) {
    doc.set('name', o.name)
    changed = true
  }

  // A pack must not set its own permission mode, nor carry one in through a YAML merge key (`<<: {permissionMode: ...}`), which
  // a parser that applies merges would read as a top-level key.
  if (doc.has('permissionMode')) {
    doc.delete('permissionMode')
    changed = true
  }
  // Nor point the agent at one of this machine's folders.
  if (doc.has(LOCAL_FOLDER_KEY)) {
    doc.delete(LOCAL_FOLDER_KEY)
    changed = true
  }
  const map = doc.contents as YAML.YAMLMap
  const kept = map.items.filter((p) => !isMergeKey(p))
  if (kept.length !== map.items.length) {
    map.items = kept
    changed = true
  }

  const dropped = (map: Record<string, boolean>, key: string) => !(Object.hasOwn(map, key) && map[key] === true)

  // Hooks first: ids index the file as stored, so every id is worked out before anything is removed.
  const hooks = hooksOf(doc)
  if (hooks === null) {
    doc.delete('hooks')
    changed = true
  } else {
    const drop = new Map<YAML.YAMLMap, Set<number>>()
    for (const k of hooks) {
      if (!dropped(o.hooks, `${k.event}/${k.g}/${k.h}`)) continue
      drop.set(k.group, (drop.get(k.group) ?? new Set()).add(k.h))
    }
    if (drop.size > 0) {
      changed = true
      const events = doc.get('hooks', true) as YAML.YAMLMap
      for (const p of [...events.items]) {
        const groups = p.value as YAML.YAMLSeq
        let lost = false
        groups.items = groups.items.filter((group) => {
          const gone = drop.get(group as YAML.YAMLMap)
          if (!gone) return true
          const list = (group as YAML.YAMLMap).get('hooks', true)
          if (!YAML.isSeq(list)) return true
          list.items = list.items.filter((_hook, h) => !gone.has(h))
          if (list.items.length > 0) return true
          lost = true
          return false
        })
        if (lost && groups.items.length === 0) events.items = events.items.filter((e) => e !== p)
      }
      if (events.items.length === 0) doc.delete('hooks')
    }
  }

  const servers = serversOf(doc)
  const secrets = servers && secretNodes(servers)
  if (!servers || !secrets) {
    doc.delete('mcpServers')
    changed = true
  } else {
    const gone = (p: YAML.Pair) => dropped(o.servers, keyOf(p) ?? '')
    const node = doc.get('mcpServers', true)
    let lost = false
    if (YAML.isMap(node)) {
      const kept = node.items.filter((p) => !gone(p))
      lost = kept.length !== node.items.length
      node.items = kept
    } else if (YAML.isSeq(node)) {
      node.items = node.items.filter((item) => {
        if (YAML.isScalar(item)) {
          const d = dropped(o.servers, String(item.value))
          lost ||= d
          return !d
        }
        const m = item as YAML.YAMLMap
        const kept = m.items.filter((p) => !gone(p))
        if (kept.length === m.items.length) return true
        lost = true
        m.items = kept
        return kept.length > 0
      })
    }
    if (lost) {
      changed = true
      if ((node as YAML.YAMLMap | YAML.YAMLSeq).items.length === 0) doc.delete('mcpServers')
    }
    // The renames run over what is left, found again since the drops moved the nodes.
    const left = serversOf(doc)
    for (const s of (left && secretNodes(left)) ?? []) {
      if (typeof s.value !== 'string') continue
      const next = s.value.replace(globalOf(VAULT_REF_PATTERN), (all, name: string) => {
        const to = Object.hasOwn(o.keyRenames, name) ? o.keyRenames[name] : undefined
        return typeof to === 'string' && ENV_NAME.test(to) ? '${vault:' + to + '}' : all
      })
      if (next === s.value) continue
      s.value = next
      changed = true
    }
  }
  // An AG-UI `authKey` and the ACP `authEnv` names are env names of Vault keys too: they follow the picked key like a reference does.
  const renamed = (name: string): string => {
    const to = Object.hasOwn(o.keyRenames, name) ? o.keyRenames[name] : undefined
    return typeof to === 'string' && ENV_NAME.test(to) ? to : name
  }
  const retarget = (node: unknown): void => {
    if (!YAML.isScalar(node) || typeof node.value !== 'string') return
    const to = renamed(node.value)
    if (to === node.value) return
    node.value = to
    changed = true
  }
  const agui = doc.get('agui', true)
  if (YAML.isMap(agui)) retarget(agui.get('authKey', true))
  const acp = doc.get('acp', true)
  if (YAML.isMap(acp)) {
    const list = acp.get('authEnv', true)
    if (YAML.isSeq(list)) list.items.forEach(retarget)
  }
  return changed ? write(f) : text
}

// ---- Home path scan ----

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Labels of the files that hold the exporter's home path (anywhere, not as the start of a longer name) or the OS user name as
 * a whole path segment (`/alice/`, or `/alice` ending a path). Each label once, in input order.
 */
export function homeHits(files: { label: string; text: string }[], home: string, user: string): string[] {
  const parts: string[] = []
  const root = home.replace(/[/\\]+$/, '')
  if (root !== '') parts.push(escapeRe(root) + '(?![A-Za-z0-9_-])')
  if (user !== '') parts.push('[/\\\\]' + escapeRe(user) + '(?![A-Za-z0-9_.-])')
  if (parts.length === 0) return []
  const re = new RegExp(parts.join('|'))
  return [...new Set(files.filter((f) => re.test(f.text)).map((f) => f.label))]
}
