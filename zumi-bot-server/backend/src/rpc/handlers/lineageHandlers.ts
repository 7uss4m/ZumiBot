import { str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'
export function createLineageHandlers(d: Pick<HandlerDeps, 'lineage'>): AreaHandlers {
  return {
    'lineage:files': (chatId) => {
      if (!d.lineage) throw new Error('Why this line? is not available.')
      return d.lineage.files(str(chatId, 'chatId'))
    },
    'lineage:file': (chatId, path) => {
      if (!d.lineage) throw new Error('Why this line? is not available.')
      return d.lineage.file(str(chatId, 'chatId'), str(path, 'path'))
    }
  }
}
