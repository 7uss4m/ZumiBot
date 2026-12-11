import type { AgentSummary } from '@zumibot/shared/types'

/**
 * Where a chat of the agent starts when nothing is picked for it: its default folder (`defaultFolder:` in the agent file,
 * listed only while it is a folder), else the last folder picked for it while that is still one, else null.
 */
export async function agentFolder(
  name: string,
  agents: readonly AgentSummary[],
  last: string | undefined,
  isDir: (p: string) => Promise<boolean>
): Promise<string | null> {
  const own = agents.find((a) => a.name === name && a.error === null)?.defaultFolder
  if (own) return own
  return last && (await isDir(last)) ? last : null
}
