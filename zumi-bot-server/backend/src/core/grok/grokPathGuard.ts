import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, relative, resolve } from 'node:path'
import { realOf } from '../isolation/fileGuard'
import { AUDIT_GUARD_TEXT, VAULT_GUARD_TEXT } from '../vault/vaultGuard'

// The path half of a Grok run's vault guard. Claude's file tools also have deny rules on the private files; Grok takes none, and the
// text test alone misses `../x/vault.key`, a link, and a search over a folder above. So each path of a call is resolved here.

export interface PrivatePaths {
  /** The vault key's folder, vault.json and connectors.json. */
  vault: string[]
  audit: string[]
}

export const GROK_SEARCH_TEXT = "This search would also read ZumiBot's private files. Search in a narrower folder."

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null)
const PATH_KEY = /path|file|dir|folder|root|target|uri/i
const MAX_DEPTH = 6

const inside = (path: string, root: string): boolean => {
  const r = relative(root, path)
  return r === '' || (!r.startsWith('..') && !isAbsolute(r))
}

/** Every string a call gives under a path-like name, its nested objects and lists included (an MCP call carries its own arguments). */
function pathsIn(v: unknown, key: string, depth: number, out: string[]): void {
  if (depth > MAX_DEPTH) throw new Error('too deep')
  if (typeof v === 'string') {
    if (PATH_KEY.test(key) && v !== '' && !v.includes('\n')) out.push(v)
  } else if (Array.isArray(v)) for (const x of v) pathsIn(x, key, depth + 1, out)
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) pathsIn(x, k, depth + 1, out)
}

/** The line a call is refused with, or null when it may run. An input it cannot read is refused. */
export function grokPathVerdict(
  inputJson: string,
  priv: PrivatePaths,
  home: string = homedir(),
  real: (p: string) => string = realpathSync
): string | null {
  let call: Obj | null
  const given: string[] = []
  try {
    call = obj(JSON.parse(inputJson))
    if (!call) return VAULT_GUARD_TEXT
    pathsIn(call.toolInput ?? call.tool_input, '', 0, given)
  } catch {
    return VAULT_GUARD_TEXT
  }
  const input = obj(call.toolInput ?? call.tool_input) ?? {}
  const name = String(call.toolName ?? call.tool_name ?? '')
  const cwd = typeof call.cwd === 'string' && isAbsolute(call.cwd) ? call.cwd : null
  // A search by content prints what it finds. A listing shows names only, so it may cover a folder above.
  const search =
    /grep|search|find/i.test(name) && !/web/i.test(name) && (typeof input.pattern === 'string' || typeof input.query === 'string')
  if (search && given.length === 0) given.push('.')
  const vault = priv.vault.map((p) => realOf(p, real))
  const audit = priv.audit.map((p) => realOf(p, real))
  for (const g of given) {
    const p = g.replace(/^file:\/\//, '').replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, () => home)
    if (!isAbsolute(p) && cwd === null) return VAULT_GUARD_TEXT
    const path = realOf(resolve(cwd ?? '/', p), real)
    if (vault.some((v) => inside(path, v))) return VAULT_GUARD_TEXT
    if (audit.some((a) => inside(path, a))) return AUDIT_GUARD_TEXT
    if (search && [...vault, ...audit].some((x) => inside(x, path))) return GROK_SEARCH_TEXT
  }
  return null
}

export const encodePrivate = (p: PrivatePaths): string => Buffer.from(JSON.stringify(p)).toString('base64url')

export function decodePrivate(arg: string | undefined): PrivatePaths | null {
  try {
    const v = JSON.parse(Buffer.from(arg ?? '', 'base64url').toString('utf8')) as PrivatePaths
    const ok = (x: unknown) => Array.isArray(x) && x.every((s) => typeof s === 'string' && isAbsolute(s))
    return ok(v.vault) && ok(v.audit) && v.vault.length > 0 ? v : null
  } catch {
    return null
  }
}
