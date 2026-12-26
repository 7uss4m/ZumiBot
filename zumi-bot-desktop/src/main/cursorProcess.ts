import { app } from 'electron'
import { stdin, stdout } from 'node:process'
import { parseDesktopCursor } from '@zumibot/shared/desktop'
import { createAgentCursors } from './agentCursor'
import { cursorViewId, readCursorLines } from './cursorHost'

app.commandLine.appendSwitch('noerrdialogs')
app.setPath('userData', app.commandLine.getSwitchValue('user-data-dir'))
app.on('window-all-closed', () => {})

const cursors = createAgentCursors({
  onStop: (viewId, chatId) => stdout.write(JSON.stringify({ stop: { viewId, chatId } }) + '\n')
})

function quit(): void {
  cursors.closeAll()
  app.exit(0)
}

// Start watching the pipe before ready so an early parent exit also ends this process.
stdin.once('end', quit)
stdin.on('error', quit)
stdout.on('error', quit)
readCursorLines(stdin, (message) => {
  if (!app.isReady()) return
  if (message['closeAll'] === true) cursors.closeAll()
  else if (cursorViewId(message['closeView'])) cursors.closeView(message['closeView'])
  else {
    const { viewId, cursor } = (message['show'] ?? {}) as Record<string, unknown>
    const parsed = parseDesktopCursor(cursor)
    if (cursorViewId(viewId) && parsed) cursors.show(viewId, parsed)
  }
})
void app.whenReady().then(() => {
  stdout.write('{"ready":true}\n')
})
