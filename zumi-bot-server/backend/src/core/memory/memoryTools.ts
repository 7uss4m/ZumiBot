import {
  BODY_MAX,
  checkMemoryInput,
  DESCRIPTION_MAX,
  isMemoryFileName,
  MEMORY_TYPES,
  TITLE_MAX,
  type MemoryInput
} from '@zumibot/shared/memory'

// Agent memory for the engines that have none of their own (docs/architecture/agents.md). Claude keeps its CLI's own tools.

export type MemoryCall = { op: 'read'; file?: string } | { op: 'save'; file?: string; input: MemoryInput } | { op: 'delete'; file: string }

const obj = (properties: Record<string, unknown>, required: string[]) => ({
  type: 'object' as const,
  properties,
  required,
  additionalProperties: false
})
const FILE = { type: 'string', description: 'A memory file name from your memory index, such as user_likes_tea.md.' }

// No tool takes an agent or a folder: the server binds both from the bridge's capability.
export const memoryTools = [
  {
    name: 'read',
    description: 'Read one of your memories by its file name. With no file, read your memory index, one line per memory.',
    inputSchema: obj({ file: FILE }, [])
  },
  {
    name: 'save',
    description:
      'Save one memory that will still matter in later chats. With file, replace that memory with the new text; without, add a new one. Never save secrets.',
    inputSchema: obj(
      {
        file: FILE,
        title: { type: 'string', minLength: 1, maxLength: TITLE_MAX },
        description: { type: 'string', maxLength: DESCRIPTION_MAX, description: 'One line shown in the index.' },
        type: {
          type: 'string',
          enum: [...MEMORY_TYPES],
          description:
            'user: who the user is; feedback: how they want you to work; project: goals and decisions; reference: where to find things.'
        },
        body: { type: 'string', minLength: 1, maxLength: BODY_MAX }
      },
      ['title', 'description', 'type', 'body']
    )
  },
  {
    name: 'delete',
    description: 'Delete one of your memories that is wrong or no longer true. It goes to the Trash.',
    inputSchema: obj({ file: FILE }, ['file'])
  }
]

const INVALID = 'Invalid memory call: '
export const isInvalidCall = (text: string): boolean => text.startsWith(INVALID)
const bad = (what: string) => new Error(INVALID + what)
const record = (v: unknown): v is Record<string, unknown> => Boolean(v && typeof v === 'object' && !Array.isArray(v))
const only = (v: Record<string, unknown>, keys: string[]): boolean => Object.keys(v).every((k) => keys.includes(k))
const fileOf = (v: unknown): string => {
  if (typeof v !== 'string' || !isMemoryFileName(v)) throw bad('file must be a file name from your memory index')
  return v
}

/** Checks one tool call exactly: unknown keys are refused. Messages are plain and safe to show the agent. */
export function parseMemoryCall(name: string, args: unknown): MemoryCall {
  if (!record(args)) throw bad('arguments must be an object')
  const file = args.file === undefined ? {} : { file: fileOf(args.file) }
  switch (name) {
    case 'read':
      if (!only(args, ['file'])) throw bad('read takes only file')
      return { op: 'read', ...file }
    case 'save': {
      if (!only(args, ['file', 'title', 'description', 'type', 'body'])) throw bad('save takes file, title, description, type and body')
      if (!(MEMORY_TYPES as readonly unknown[]).includes(args.type)) throw bad(`type must be one of ${MEMORY_TYPES.join(', ')}`)
      try {
        return { op: 'save', ...file, input: checkMemoryInput(args) }
      } catch (err) {
        // checkMemoryInput names the field only.
        throw bad(`${err instanceof TypeError ? err.message : 'a field'} is missing, too long or on more than one line`)
      }
    }
    case 'delete':
      if (!only(args, ['file'])) throw bad('delete takes only file')
      return { op: 'delete', file: fileOf(args.file) }
    default:
      throw bad('unknown tool')
  }
}

/** The bridge's parsed call is the wire form the server parses again. */
export function parseMemoryWire(call: unknown): MemoryCall {
  if (!record(call) || typeof call.op !== 'string') throw bad('missing op')
  const { op, input, ...args } = call
  return parseMemoryCall(op, record(input) ? { ...args, ...input } : args)
}
