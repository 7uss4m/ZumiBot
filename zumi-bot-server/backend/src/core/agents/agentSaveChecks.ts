import { ACP_TEXT, refusedArg } from '@zumibot/shared/acp'
import { markEngine, spendCapRefusal, type Engine, type EngineCaps } from '@zumibot/shared/engine'
import type { AgentFields } from '@zumibot/shared/frontmatter'
import { LOCAL_TEXT, looksLikeClaude } from '@zumibot/shared/localModels'
import { checkUrl, resolveTarget, type AguiLookup } from '../agui/aguiEndpoint'

/**
 * The checks an agent file passes before it is written, whoever writes it (agents:save, a pack install): a refused ACP argument,
 * a Local agent with no model, or one Claude Code would take for Anthropic's, a daily cap its engine cannot hold, a remote endpoint that is not public. The first failing one's sentence, or null.
 * It records no launch trust: that stays with agents:save.
 * `resolve: false` leaves out the DNS lookup of a remote endpoint's host (the shape and literal checks stay): a pack's review runs
 * it before the user has said Install, and a hostname the pack chose must not be looked up by merely opening the pack.
 */
export async function agentSaveChecks(
  fields: AgentFields,
  d: { caps: (engine: Engine) => EngineCaps; aguiEndpoint?: { allowLocal: boolean; lookup?: AguiLookup } },
  o: { resolve?: boolean } = {}
): Promise<string | null> {
  // A refused argument blocks the save itself, before anything is written: it would let the agent act without asking.
  const flag = fields.acp ? refusedArg(fields.acp.args) : null
  if (flag !== null) return ACP_TEXT.refusedArg(flag)
  if (fields.provider === 'local') {
    const model = fields.model?.trim() ?? ''
    // `inherit` is Claude Code's own word, never a model on a local server.
    if (model === '' || model === 'inherit') return LOCAL_TEXT.needsModel
    if (looksLikeClaude(model)) return LOCAL_TEXT.claudeName
  }
  // A daily cap that can't hold (the engine reports no cost) is refused, never saved and ignored.
  if (fields.dailySpendCap !== null) {
    const engine = markEngine(fields.provider ?? undefined)
    if (!d.caps(engine).cost) return spendCapRefusal(engine, fields.name)
  }
  // A remote agent's endpoint passes the URL and address checks a run makes before anything is written, since a save is
  // what confirms it: a private or loopback address (outside the dev hook) is refused with its sentence.
  const remote = fields.provider === 'ag-ui' ? fields.agui : null
  if (remote !== null) {
    const allowLocal = d.aguiEndpoint?.allowLocal ?? false
    const url = checkUrl(remote.endpoint, allowLocal)
    if ('error' in url) return url.error
    if (o.resolve === false) return null
    const target = await resolveTarget(url.url, allowLocal, d.aguiEndpoint?.lookup)
    if ('error' in target) return target.error
  }
  return null
}
