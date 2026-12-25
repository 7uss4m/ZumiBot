import { Agent, request } from 'node:http'
import { LOCAL_TEXT, looksLikeClaude, type LocalCheck, type LocalModel } from '@zumibot/shared/localModels'
import type { LocalConnection } from './localStore'

const LIST_MS = 3_000
const LOAD_MS = 5 * 60_000
const BODY_MAX = 2 * 1024 * 1024

type Obj = Record<string, unknown>
const obj = (v: unknown): Obj | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : null)
const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)
const tokens = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null)

interface Answer {
  status: number
  json: unknown
}
/** The models by the id the CLI is given, and whether each is loaded with a window we could read. */
interface Listing {
  kind: 'ollama' | 'lmstudio'
  models: (LocalModel & { loaded: boolean })[]
}

export type LocalReady = { ok: true; address: string; token: string | null; context: number | null } | { ok: false; error: string }

/** The user's Ollama or LM Studio (docs/architecture/local-models.md). Nothing is cached: a restart can change the window. */
export class LocalServer {
  constructor(private readonly d: { connection(): Promise<LocalConnection | null>; listMs?: number; loadMs?: number }) {}

  async check(): Promise<LocalCheck> {
    const to = await this.d.connection()
    if (!to) return { ok: false, error: LOCAL_TEXT.noAddress }
    try {
      const { kind, models } = await this.list(to)
      return { ok: true, kind, models: models.map(({ id, cloud, context }) => ({ id, cloud, context })) }
    } catch (err) {
      return { ok: false, error: textOf(err) }
    }
  }

  /** Checks the model and loads it, so the window is the one this chat will really get, never the model's maximum. */
  async ready(model: string, signal: AbortSignal): Promise<LocalReady> {
    if (looksLikeClaude(model)) return { ok: false, error: LOCAL_TEXT.claudeName }
    const to = await this.d.connection()
    if (!to) return { ok: false, error: LOCAL_TEXT.noAddress }
    try {
      let { kind, models } = await this.list(to, signal)
      let found = pick(models, model)
      if (!found) return { ok: false, error: LOCAL_TEXT.noModel }
      if (!found.cloud && kind === 'ollama') {
        // Asked for the model itself too: the list is not the only place Ollama may say that it runs elsewhere.
        const shown = await this.call(to, 'POST', '/api/show', { model: found.id }, signal)
        const info = obj(shown.json)
        if (shown.status !== 200 || !info) throw new Failure(LOCAL_TEXT.unreachable)
        if (remote(info)) found = { ...found, cloud: true }
      }
      if (found.cloud) return { ok: false, error: LOCAL_TEXT.cloud }
      if (!found.loaded) {
        const loaded =
          kind === 'ollama'
            ? await this.call(to, 'POST', '/api/generate', { model: found.id, stream: false }, signal, this.d.loadMs ?? LOAD_MS)
            : await this.call(to, 'POST', '/api/v1/models/load', { model: found.id }, signal, this.d.loadMs ?? LOAD_MS)
        if (loaded.status !== 200) throw new Failure(LOCAL_TEXT.failed)
        ;({ kind, models } = await this.list(to, signal))
        found = pick(models, model)
        if (!found) return { ok: false, error: LOCAL_TEXT.noModel }
      }
      return { ok: true, ...to, context: found.context }
    } catch (err) {
      return { ok: false, error: textOf(err) }
    }
  }

  // Each server has its own list, and answers the other's path with an error of its own shape.
  private async list(to: LocalConnection, signal?: AbortSignal): Promise<Listing> {
    const tags = await this.call(to, 'GET', '/api/tags', undefined, signal)
    const ollama = tags.status === 200 ? rows(tags.json) : null
    if (ollama?.every((m) => text(m.name) !== null)) {
      const running = rows((await this.call(to, 'GET', '/api/ps', undefined, signal)).json) ?? []
      return {
        kind: 'ollama',
        models: ollama.flatMap((m) => {
          const id = text(m.name)!
          if (Array.isArray(m.capabilities) && !m.capabilities.includes('completion')) return []
          const up = running.find((r) => r.name === id || r.model === id)
          return [{ id, cloud: remote(m) || /[:-]cloud$/i.test(id), context: tokens(up?.context_length), loaded: up !== undefined }]
        })
      }
    }
    const listed = await this.call(to, 'GET', '/api/v1/models', undefined, signal)
    if ([tags.status, listed.status].some((s) => s === 401 || s === 403)) throw new Failure(LOCAL_TEXT.token)
    const studio = listed.status === 200 ? rows(listed.json) : null
    if (!studio?.every((m) => text(m.key) !== null)) throw new Failure(LOCAL_TEXT.unreachable)
    return {
      kind: 'lmstudio',
      models: studio.flatMap((m) => {
        if (m.type !== 'llm') return []
        const instances = Array.isArray(m.loaded_instances) ? m.loaded_instances.map(obj) : []
        const windows = instances.map((i) => tokens(obj(i?.config)?.context_length))
        // Any of several may answer, so the smallest window is the one to count on; one we can't read makes all unknown.
        const context = windows.length > 0 && windows.every((w) => w !== null) ? Math.min(...(windows as number[])) : null
        return [{ id: text(m.key)!, cloud: remote(m), context, loaded: instances.length > 0 }]
      })
    }
  }

  // node:http follows no redirect, and an agent of its own takes no proxy from the environment.
  private call(
    to: LocalConnection,
    method: 'GET' | 'POST',
    path: string,
    body?: Obj,
    signal?: AbortSignal,
    ms = this.d.listMs ?? LIST_MS
  ): Promise<Answer> {
    const limit = AbortSignal.timeout(ms)
    return new Promise<Answer>((resolve, reject) => {
      const fail = () => reject(new Failure(LOCAL_TEXT.unreachable))
      const agent = new Agent()
      const req = request(
        new URL(path, to.address),
        {
          method,
          agent,
          signal: signal ? AbortSignal.any([signal, limit]) : limit,
          headers: {
            ...(body ? { 'content-type': 'application/json' } : {}),
            ...(to.token !== null ? { authorization: `Bearer ${to.token}` } : {})
          }
        },
        (res) => {
          const chunks: Buffer[] = []
          let size = 0
          res.on('error', fail)
          res.on('aborted', fail)
          res.on('data', (c: Buffer) => {
            size += c.length
            if (size > BODY_MAX) {
              fail()
              req.destroy()
            } else chunks.push(c)
          })
          res.on('end', () => {
            const status = res.statusCode ?? 0
            let json: unknown = null
            try {
              json = JSON.parse(Buffer.concat(chunks).toString('utf8'))
            } catch {
              // An error page's status still tells something; a good answer that is no JSON is no model server.
              if (status === 200) return fail()
            }
            resolve({ status, json })
          })
        }
      )
      req.on('error', fail)
      req.on('close', () => agent.destroy())
      req.end(body ? JSON.stringify(body) : undefined)
    })
  }
}

/** Carries one of LOCAL_TEXT's sentences: nothing a server said is ever shown. */
class Failure extends Error {}
const textOf = (err: unknown): string => (err instanceof Failure ? err.message : LOCAL_TEXT.unreachable)

const rows = (v: unknown): Obj[] | null => {
  const list = obj(v)?.models
  if (!Array.isArray(list)) return null
  const all = list.map(obj)
  return all.every((m) => m !== null) ? (all as Obj[]) : null
}
// Ollama serves cloud models at the same local address, marked by where they really run.
const remote = (m: Obj): boolean => Boolean(m.remote_model) || Boolean(m.remote_host)
// Ollama reads a name with no tag as `:latest`.
const pick = (models: Listing['models'], model: string): Listing['models'][number] | undefined =>
  models.find((m) => m.id === model) ?? models.find((m) => m.id === `${model}:latest`)
