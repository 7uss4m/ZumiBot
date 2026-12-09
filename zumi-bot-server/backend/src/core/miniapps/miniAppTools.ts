import { MINIAPP_CODE_MAX, MINIAPP_SERVER, MINIAPP_SET_DATA_TOOL, MINIAPP_TITLE_MAX, MINIAPP_UPDATE_TOOL } from '@zumibot/shared/miniApps'

export type MiniAppCall =
  | { op: 'miniapps_list' }
  | { op: 'miniapps_get'; id: string }
  | { op: 'miniapps_set_data'; id: string; json: unknown }
  | { op: 'miniapps_update'; id: string; code: string; title?: string }

export { MINIAPP_SERVER }

export const MINIAPP_READONLY_REFUSAL = 'Mini-app writes are not available in read-only mode'

/**
 * The CLI asks before `miniapps_set_data` (auto-allowed by ZumiBot only for the creator chat's agent) and
 * `miniapps_update` (always requires user approval, never remembered).
 */
export const MINIAPP_ASK_SETTINGS: string = JSON.stringify({
  permissions: { ask: [MINIAPP_SET_DATA_TOOL, MINIAPP_UPDATE_TOOL] }
})

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/
const idSchema = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,128}$', description: 'Pinned Mini-App id from miniapps_list.' }
const obj = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object' as const,
  properties,
  required,
  additionalProperties: false
})

export const miniAppTools = [
  {
    name: 'miniapps_list',
    description: 'List pinned Mini-Apps with id, title, format, source chat, updatedAt, and data feed updatedAt.',
    inputSchema: obj({})
  },
  {
    name: 'miniapps_get',
    description: 'Read a pinned Mini-App title, format, source code, and current data feed (never user saved state).',
    inputSchema: obj({ id: idSchema }, ['id'])
  },
  {
    name: 'miniapps_set_data',
    description: 'Write (or pass null to clear) the JSON data feed of a pinned Mini-App. Pushed live to open views via window.zumi.data.',
    inputSchema: obj(
      {
        id: idSchema,
        json: { description: 'Any JSON-serializable data payload (up to 512 KiB), or null to clear the data feed.' }
      },
      ['id', 'json']
    )
  },
  {
    name: 'miniapps_update',
    description:
      'Replace the code (and optionally title) of a pinned Mini-App. Always asks user approval and resets granted app permissions.',
    inputSchema: obj(
      {
        id: idSchema,
        code: { type: 'string', maxLength: MINIAPP_CODE_MAX, description: 'Full replacement HTML, JSX, or TSX source code.' },
        title: { type: 'string', maxLength: MINIAPP_TITLE_MAX, description: 'Optional updated title.' }
      },
      ['id', 'code']
    )
  }
]

/** Read-only subset exposed to engines without forced MCP client approval (e.g. Codex). */
export const miniAppReadTools = miniAppTools.filter((t) => t.name === 'miniapps_list' || t.name === 'miniapps_get')

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function exact(value: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(value).every((k) => keys.includes(k))
}

const bad = (what: string) => new Error(`Invalid mini-app call: ${what}`)

function parseId(v: unknown): string {
  if (typeof v !== 'string' || !SAFE_ID.test(v)) throw bad('id must be a valid mini-app id')
  return v
}

/** Validates one MCP tool call strictly; rejects unknown keys or out-of-range fields. */
export function parseMiniAppCall(name: string, args: unknown): MiniAppCall {
  if (!record(args)) throw bad('arguments must be an object')
  switch (name) {
    case 'miniapps_list':
      if (!exact(args, [])) throw bad('miniapps_list takes no arguments')
      return { op: 'miniapps_list' }
    case 'miniapps_get':
      if (!exact(args, ['id'])) throw bad('miniapps_get takes id')
      return { op: 'miniapps_get', id: parseId(args.id) }
    case 'miniapps_set_data':
      if (!exact(args, ['id', 'json']) || !Object.prototype.hasOwnProperty.call(args, 'json') || args.json === undefined) {
        throw bad('miniapps_set_data takes id and json')
      }
      return { op: 'miniapps_set_data', id: parseId(args.id), json: args.json }
    case 'miniapps_update': {
      if (!exact(args, ['id', 'code', 'title']) || typeof args.code !== 'string') {
        throw bad('miniapps_update takes id, code, and optional title')
      }
      if (Buffer.byteLength(args.code, 'utf8') > MINIAPP_CODE_MAX) {
        throw bad(`code exceeds ${MINIAPP_CODE_MAX} bytes`)
      }
      const call: MiniAppCall = { op: 'miniapps_update', id: parseId(args.id), code: args.code }
      if (args.title !== undefined) {
        if (typeof args.title !== 'string' || !args.title.trim() || args.title.length > MINIAPP_TITLE_MAX) {
          throw bad(`title must be 1 to ${MINIAPP_TITLE_MAX} characters`)
        }
        call.title = args.title
      }
      return call
    }
    default:
      throw bad('unknown tool')
  }
}

/** Validates a wire call sent over the line IPC. */
export function parseMiniAppWire(call: unknown): MiniAppCall {
  if (!record(call) || typeof call.op !== 'string') throw bad('missing op')
  const { op, ...args } = call
  return parseMiniAppCall(op, args)
}
