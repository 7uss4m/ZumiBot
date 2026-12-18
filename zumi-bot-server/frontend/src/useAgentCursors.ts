import { useEffect } from 'react'
import type { ZumiBotApi } from '@zumibot/shared/types'

/**
 * Computer use on "My computer": the desktop shell draws each agent's name tag where its pointer acts on the user's
 * screen. The page only relays: the server's cursor events to the shell, the tag's Stop back as a chat stop, and each new
 * card for the user's screen, which brings the app forward on its chat. A browser tab or a shell without the hook does
 * nothing.
 */
export function useAgentCursors(api: ZumiBotApi, on: boolean): void {
  useEffect(() => {
    const shell = api.desktop
    if (!on || !shell?.agentCursor) return
    const offs = [api.desktops.onCursor((c) => shell.agentCursor?.(c))]
    // The ask's own chat is answered higher up: its parent gets the same push without `asked`.
    offs.push(
      api.chats.onPush((p) => {
        if (p.kind === 'approvals' && p.computer && !p.asked && p.pending > 0) shell.agentApproval?.(p.chatId)
      })
    )
    if (shell.onAgentCursorStop) offs.push(shell.onAgentCursorStop((chatId) => void api.chats.stop(chatId).catch(() => undefined)))
    return () => {
      for (const off of offs) off()
    }
  }, [api, on])
}
