import type { Attachment, ChatItem } from '@zumibot/shared/types'

/** Every image the run's tool calls returned (screenshots, a Read of a .png), in call order. */
export function runImages(tools: readonly ChatItem[]): Attachment[] {
  return tools.flatMap((t) => (t.type === 'tool' ? (t.images ?? []) : []))
}
