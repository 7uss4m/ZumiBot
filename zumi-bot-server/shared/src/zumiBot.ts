export const ZUMI_BOT_NAME = 'zumi-bot'
export const builtInError = (name: string): string => `${name} is built in and cannot be changed`

/**
 * What the UI says about Zumi Bot. Its file's `description` is written for Claude (it decides delegation), so people
 * read this line instead: in the sidebar, an empty chat's intro and the island.
 */
export const ZUMI_BOT_BLURB = 'Your built-in helper. Chat with it, or ask it to set up agents, routines and workflows for you.'

/** The line shown under an agent's name: its description, or Zumi Bot's own line for people. */
export const agentBlurb = (agent: { name: string; description: string; builtIn?: boolean }): string =>
  agent.builtIn === true && agent.name === ZUMI_BOT_NAME ? ZUMI_BOT_BLURB : agent.description
