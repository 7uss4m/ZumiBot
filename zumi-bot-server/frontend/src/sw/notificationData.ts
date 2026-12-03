import type { NotifyPayload } from '@zumibot/shared/notify'

// Pure so a test can pin it: a field dropped here (the card once was) silently breaks the click for web push.
export function notificationData(raw: NotifyPayload, agents: string[]) {
  return {
    chatId: raw.chatId,
    kind: raw.kind,
    at: raw.at,
    agents,
    run: raw.run ?? null,
    message: raw.message ?? null,
    inbox: raw.inbox === true,
    card: raw.card ?? null
  }
}
