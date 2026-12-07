import { stat } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import type { SaveMeta } from '@zumibot/shared/definitionHistory'
import { EXT_TEXT } from '@zumibot/shared/extensions'
import { NAME_PATTERN } from '@zumibot/shared/frontmatter'

// Argument checkers shared by the RPC handler areas: every argument arrives as untyped JSON.

export function str(v: unknown, what: string): string {
  if (typeof v !== 'string') throw new TypeError(`${what} must be a string`)
  return v
}

/** A string of at most `max` characters: a pasted value is bounded before anything reads it. */
export function strMax(v: unknown, what: string, max: number): string {
  const s = str(v, what)
  if (s.length > max) throw new TypeError(`${what} must be at most ${max} characters`)
  return s
}

export function strings(v: unknown, what: string): string[] {
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new TypeError(`${what} must be an array of strings`)
  return v as string[]
}

export function bool(v: unknown, what: string): boolean {
  if (typeof v !== 'boolean') throw new TypeError(`${what} must be a boolean`)
  return v
}

export const finite = (v: unknown, field: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new TypeError(`${field} must be a finite number`)
  return v
}

// A save's optional second argument (null over the socket when absent): only a finite restoredFrom is read.
export const saveMeta = (v: unknown): SaveMeta => {
  if (v === undefined || v === null) return {}
  if (typeof v !== 'object' || Array.isArray(v)) throw new TypeError('meta must be an object')
  const r = (v as { restoredFrom?: unknown }).restoredFrom
  return r === undefined || r === null ? {} : { restoredFrom: finite(r, 'restoredFrom') }
}

// An agent's name, checked as agents:save checks it (validateFields): the rule a saved file's name passed.
export function savedAgentName(v: unknown): string {
  const name = str(v, 'agentName')
  if (!NAME_PATTERN.test(name)) throw new TypeError('Name must be lowercase letters, digits and single hyphens')
  return name
}

export function stepFrom(v: unknown): number | undefined {
  if (v === undefined || v === null) return undefined
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new TypeError('from must be a non-negative integer')
  return v
}

export const MESSAGE_ID_RE = /^[A-Za-z0-9-]{1,64}$/

// The id the client gave the message it already shows, so the stored one is the same message.
export function messageId(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined
  const id = str(v, 'messageId')
  if (!MESSAGE_ID_RE.test(id)) throw new TypeError('messageId must be 1-64 letters, digits or dashes')
  return id
}

export const TODO_ID_MAX = 64

export function todoId(v: unknown): string {
  const id = str(v, 'id')
  if (id.length < 1 || id.length > TODO_ID_MAX) throw new TypeError(`id must be 1 to ${TODO_ID_MAX} characters`)
  return id
}

export const isDir = (p: string): Promise<boolean> =>
  stat(p).then(
    (s) => s.isDirectory(),
    () => false
  )

export const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

/** An existing absolute directory, normalized, so `/a/../a/` and `/a` share one cached loadout. */
export async function extFolder(v: unknown): Promise<string> {
  if (typeof v !== 'string' || !isAbsolute(v) || CONTROL_CHARS.test(v)) throw new Error(EXT_TEXT.badFolder)
  const folder = resolve(v)
  if (!(await isDir(folder))) throw new Error(EXT_TEXT.badFolder)
  return folder
}
