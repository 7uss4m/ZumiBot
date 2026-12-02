import { listDirs, makeDir } from '../../core/folders'
import { str } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type FsHandlerDeps = Pick<HandlerDeps, 'home'>

/** The fs:* RPC methods: the folder browser. */
export function createFsHandlers(d: FsHandlerDeps): AreaHandlers {
  return {
    'fs:listDirs': (path) => listDirs(path === null ? null : str(path, 'path'), d.home),
    'fs:makeDir': (parent, name) => makeDir(str(parent, 'parent'), str(name, 'name'))
  }
}
