import { GH_MISSING, PR_BODY_MAX, PR_TITLE_MAX } from '@zumibot/shared/pullRequest'
import { bool, str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type GithubHandlerDeps = Pick<HandlerDeps, 'chats' | 'github'>

/** What Create pull request sends. The service cuts and re-checks everything; these bounds only keep the request sane. */
function prInput(v: unknown): { title: string; body: string; draft: boolean } {
  const o = v as Record<string, unknown> | null
  if (typeof o !== 'object' || o === null) throw new TypeError('input must be an object')
  const title = str(o.title, 'title')
  if (title.trim() === '') throw new TypeError('title must not be empty')
  if (title.length > PR_TITLE_MAX) throw new TypeError(`title must be at most ${PR_TITLE_MAX} characters`)
  const body = o.body === undefined || o.body === null ? '' : str(o.body, 'body')
  if (body.length > PR_BODY_MAX) throw new TypeError(`body must be at most ${PR_BODY_MAX} characters`)
  return { title, body, draft: o.draft === undefined || o.draft === null ? false : bool(o.draft, 'draft') }
}

/** A check's name as the chat's own stored rollup spells it; the service refuses one it does not list. */
function checkName(v: unknown): string {
  const name = str(v, 'name')
  if (name.trim() === '' || name.length > 300) throw new TypeError('name must be 1 to 300 characters')
  return name
}

/** The github:* RPC methods: the gh CLI and pull requests from a chat's worktree branch. */
export function createGithubHandlers(d: GithubHandlerDeps): AreaHandlers {
  const { chats } = d
  const needGithub = (): NonNullable<HandlerDeps['github']> => {
    if (!d.github) throw new Error(GH_MISSING)
    return d.github
  }
  return {
    // GitHub. A push and a create happen only here, from the user's own click: no agent tool, workflow step, routine
    // or poll reaches these, and nothing in them ever writes to the repository's default branch. The one exception is
    // Night Shift's fenced PR step (core/nightShift/shiftPrs.ts), which the server runs itself for its own shift's cards.
    'github:state': async () => ({ gh: d.github ? await d.github.state() : ('missing' as const) }),
    'github:draftPr': (chatId) => needGithub().prs.draftPr(str(chatId, 'chatId')),
    'github:createPr': (chatId, input) =>
      needGithub()
        .prs.createPr(str(chatId, 'chatId'), prInput(input))
        .then(async (pr) => {
          const meta = await chats.get(str(chatId, 'chatId'))
          if (meta) needGithub().watcher.watch(meta)
          return pr
        }),
    'github:refreshPr': (chatId) =>
      needGithub()
        .prs.refreshPr(str(chatId, 'chatId'))
        .then(async (pr) => {
          const meta = await chats.get(str(chatId, 'chatId'))
          if (meta) needGithub().watcher.watch(meta)
          return pr
        }),
    'github:sendCheck': (chatId, name) => needGithub().prs.sendCheck(str(chatId, 'chatId'), checkName(name))
  }
}
