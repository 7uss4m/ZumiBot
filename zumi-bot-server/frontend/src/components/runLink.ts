import { createContext } from 'react'
import type { ProcessInfo } from '@zumibot/shared/processes'
import type { TerminalInfo } from '@zumibot/shared/terminals'

/**
 * Lets a shell block in an agent's reply run its command: in a new terminal tab of the chat when terminals are on, else as a
 * background process, whose log opens in the Processes panel.
 */
export interface RunLink {
  /** The shown chat's processes, where each block finds its latest run; null until they load. */
  list: ProcessInfo[] | null
  /** The shown chat's shells, where each block finds its latest Run tab; null until they load. */
  terminals: TerminalInfo[] | null
  /** Whether a click opens a terminal tab (else a background run). */
  inTerminal: boolean
  /** Rejects with the server's sentence when the run is refused. */
  run(chatId: string, messageId: string, command: string): Promise<void>
  open(chatId: string, processId: string): void
  /** Shows that Run tab in the Terminal view. */
  openTerminal(chatId: string, terminalId: string): void
}

/** null: no Run buttons (the island popup, which has no Processes panel to show a run in). */
export const RunLinkContext = createContext<RunLink | null>(null)

/** The finished reply a block sits in, set around that reply's text only: cards and the streaming bubble get no Run. */
export const RunBlockScope = createContext<{ chatId: string; messageId: string } | null>(null)
