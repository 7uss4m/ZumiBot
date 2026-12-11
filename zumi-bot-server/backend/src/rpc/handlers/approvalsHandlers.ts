import { homedir } from 'node:os'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import { folderRuleError, prefixRuleError, ruleOfFolder, ruleOfPrefix } from '@zumibot/shared/allowRules'
import { engineOfAgent, type Engine } from '@zumibot/shared/engine'
import { suggestRules, type RuleSuggestion } from '@zumibot/shared/ruleSuggest'
import { str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type ApprovalsHandlerDeps = Pick<HandlerDeps, 'approvals' | 'approvalsChanged' | 'agents' | 'audit'>

const COMMAND_MAX = 20_000 // the audit log's own input cap
// The engines whose Bash asks an agent's prefix rules can answer (see ChatService's approval cards).
const PREFIX_RULE_ENGINES: ReadonlySet<Engine> = new Set(['claude', 'acp', 'agy', 'grok'])

/** The approvals:* RPC methods: an agent's remembered tool rules. */
export function createApprovalsHandlers(d: ApprovalsHandlerDeps): AreaHandlers {
  const { approvals } = d
  return {
    'approvals:list': (agentName) => approvals.list(str(agentName, 'agentName')),
    // A Bash card's "Always allow?" hint: prefixes of `command` the user has approved often for this agent, counted from the
    // audit log. Read-only: the card's click stores the rule through approvals:addCli. A Claude agent's turns take CLI rules
    // and ZumiBot applies them to an ACP agent's (Antigravity, ACP, Grok) Bash asks; other engines, Zumi Bot and a log
    // that is off get none.
    'approvals:suggest': async (agentName, command): Promise<RuleSuggestion[]> => {
      const agent = str(agentName, 'agentName')
      const cmd = str(command, 'command')
      if (cmd.length > COMMAND_MAX) throw new TypeError('command is too long')
      if (!d.audit || agent === '' || agent === ZUMI_BOT_NAME) return []
      const summary = (await d.agents.list()).find((a) => a.name === agent && a.error === null)
      if (!summary || !PREFIX_RULE_ENGINES.has(engineOfAgent(summary))) return []
      const held = approvals.list(agent).flatMap((r) => (r.cli === undefined ? [] : [r.cli]))
      return suggestRules(cmd, await d.audit.approvedCommands(agent), held)
    },
    'approvals:remove': async (agentName, key) => {
      const agent = str(agentName, 'agentName')
      await approvals.remove(agent, str(key, 'key'))
      d.approvalsChanged(agent)
      return approvals.list(agent)
    },
    // Agent Studio's Add: the same CLI rule the Allow card makes for an agent, typed by the user. No refused command to match,
    // so only the rule's own checks apply; the server's home folder (and any folder holding it) is refused.
    'approvals:addCli': async (agentName, kind, value) => {
      const agent = str(agentName, 'agentName')
      if (kind !== 'prefix' && kind !== 'folder') throw new TypeError("kind must be 'prefix' or 'folder'")
      const v = str(value, 'value').trim()
      if (agent === '' || agent === ZUMI_BOT_NAME) throw new Error('Zumi Bot and an unnamed agent take no rules')
      const bad = kind === 'prefix' ? prefixRuleError(v) : folderRuleError(v, homedir())
      if (bad) throw new Error(bad)
      const rule = kind === 'prefix' ? ruleOfPrefix(v) : ruleOfFolder(v)
      await approvals.add(agent, {
        key: JSON.stringify(['cli', rule]),
        toolName: kind === 'prefix' ? 'Bash' : 'Read',
        command: null,
        cli: rule
      })
      d.approvalsChanged(agent)
      return approvals.list(agent)
    }
  }
}
