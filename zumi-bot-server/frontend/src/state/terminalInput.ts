import type { ChatItem } from '@zumibot/shared/types'
import type { InputRequest } from '@zumibot/shared/terminalInput'

type Card = Extract<ChatItem, { type: 'input-request' }>

export const inputPending = (items: readonly ChatItem[]): Card[] =>
  items.filter((i): i is Card => i.type === 'input-request' && i.request.status === 'pending')

const PROGRAM_LABEL = { sudo: 'sudo', ssh: 'ssh', git: 'git' } as const

/** What the card says: who asks, the outcome once it ended (never the answer), and whether the field hides what is typed. */
export function inputCardView(r: InputRequest): { title: string; outcome: string | null; masked: boolean } {
  if (r.kind === 'link') return { title: 'A command opened a link', outcome: null, masked: false }
  const program = r.program ? PROGRAM_LABEL[r.program] : 'A command'
  const what = r.kind === 'secret' ? 'a password' : 'an answer'
  const outcome =
    r.status === 'answered'
      ? `Sent to ${program}.`
      : r.status === 'cancelled'
        ? `Cancelled. ${program} got no answer.`
        : r.status === 'expired'
          ? 'Nobody answered in time.'
          : r.status === 'interrupted'
            ? 'The command ended before an answer.'
            : null
  return { title: `${program} needs ${what}`, outcome, masked: r.kind === 'secret' }
}
