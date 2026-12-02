import { homedir } from 'node:os'
import { ZUMI_BOT_NAME } from '@zumibot/shared/zumiBot'
import { folderRuleError, prefixRuleError, ruleOfFolder, ruleOfPrefix } from '@zumibot/shared/allowRules'
import { str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type ApprovalsHandlerDeps = Pick<HandlerDeps, 'approvals' | 'approvalsChanged'>

/** The approvals:* RPC methods: an agent's remembered tool rules. */
export function createApprovalsHandlers(d: ApprovalsHandlerDeps): AreaHandlers {
  const { approvals } = d
  return {
    'approvals:list': (agentName) => approvals.list(str(agentName, 'agentName')),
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
