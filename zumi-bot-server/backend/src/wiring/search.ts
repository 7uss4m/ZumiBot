import type { DispatchService } from '../core/dispatch/dispatchService'
import { SearchIndex } from '../core/search/searchIndex'
import type { ChatStore } from '../core/store/chatStore'
import type { UsageService } from '../core/usage/usageService'

export interface SearchNeeds {
  chats: ChatStore
  usage: Pick<UsageService, 'noteItems'>
  dispatch: Pick<DispatchService, 'noteItems'>
}

/**
 * Every chat's messages, for chats:search (docs/architecture/message-search.md): built in the background once the server
 * listens, kept by the chat store's items listener, which also feeds usage and dispatch.
 */
export function wireSearch(needs: SearchNeeds) {
  const { chats, usage, dispatch } = needs
  const search = new SearchIndex({ store: chats, log: (l) => console.error(l) })
  chats.setItemsListener((id, items) => {
    usage.noteItems(id, items)
    dispatch.noteItems(id, items)
    search.note(id, items)
  })
  return { search }
}
