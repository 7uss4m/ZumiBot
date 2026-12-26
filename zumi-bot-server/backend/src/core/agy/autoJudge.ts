import { ruleVerdict } from '@zumibot/shared/autoJudgeRules'
import { autoCheckFits, type AutoCheckCall, type AutoCheckVerdict } from './autoCheck'

/** Antigravity's Auto: the fixed rules first, then Haiku for what they cannot place. Any failure asks. */
export interface JudgeResult {
  verdict: 'allow' | 'ask'
  by: 'rule' | 'check'
  reason: string
}
export interface AgyJudge {
  judge(chatId: string, req: JudgeRequest, signal: AbortSignal): Promise<JudgeResult>
}
export interface JudgeRequest {
  toolName: string
  /** As the agent sent it, for the fixed rules. */
  input: unknown
  /** The same with API keys scrubbed: all that the check and its cache get. */
  shown: unknown
  folder: string
}

export const CHECK_FAILED_REASON = 'The safety check gave no answer'
export const TOO_LONG_REASON = 'The call is too long to check'
export const JUDGE_CACHE_MAX = 200
export const JUDGE_CACHE_CHATS = 100

export function createAgyJudge(d: {
  home: string
  check(chatId: string, call: AutoCheckCall, signal: AbortSignal): Promise<AutoCheckVerdict | null>
}): AgyJudge {
  // Per chat, oldest first (Map order): a command repeated in a chat is checked once. Rule verdicts are instant, not kept.
  const cache = new Map<string, Map<string, AutoCheckVerdict>>()
  const remember = (chatId: string, key: string, v: AutoCheckVerdict) => {
    let m = cache.get(chatId)
    if (!m) {
      if (cache.size >= JUDGE_CACHE_CHATS) cache.delete(cache.keys().next().value!)
      m = new Map()
      cache.set(chatId, m)
    }
    if (m.size >= JUDGE_CACHE_MAX) m.delete(m.keys().next().value!)
    m.set(key, v)
  }
  const decide: AgyJudge['judge'] = async (chatId, req, signal) => {
    const rule = ruleVerdict({ toolName: req.toolName, input: req.input }, { folder: req.folder, home: d.home })
    if (rule.verdict !== 'check') return { verdict: rule.verdict, by: 'rule', reason: rule.reason }
    const failed: JudgeResult = { verdict: 'ask', by: 'check', reason: CHECK_FAILED_REASON }
    if (signal.aborted) return failed
    const shown = req.shown as { cwd?: unknown } | null
    const cwd = typeof shown?.cwd === 'string' && shown.cwd.trim() !== '' ? shown.cwd.trim() : req.folder
    const call: AutoCheckCall = { toolName: req.toolName, input: req.shown, cwd, folder: req.folder }
    // The check refuses a cut call too; asking here says why.
    if (!autoCheckFits(call)) return { verdict: 'ask', by: 'check', reason: TOO_LONG_REASON }
    const key = JSON.stringify([call.toolName, call.input, call.cwd, call.folder])
    const hit = cache.get(chatId)?.get(key)
    if (hit) return { ...hit, by: 'check' }
    let v: AutoCheckVerdict | null
    try {
      v = await d.check(chatId, call, signal)
    } catch {
      v = null
    }
    if (!v || signal.aborted) return failed
    const answer = { verdict: v.verdict, reason: v.reason || (v.verdict === 'allow' ? 'judged safe' : 'judged risky') }
    remember(chatId, key, answer)
    return { ...answer, by: 'check' }
  }
  return {
    // Never rejects: a call that breaks the rules or the measuring is one to ask about.
    judge: (chatId, req, signal) =>
      decide(chatId, req, signal).catch((): JudgeResult => ({ verdict: 'ask', by: 'rule', reason: CHECK_FAILED_REASON }))
  }
}
