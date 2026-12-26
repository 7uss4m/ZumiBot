import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { api } from './api'
import App from './App'
import { AppBoundary } from './components/ErrorBoundary'
import { TooltipLayer } from './components/TooltipLayer'
import { followKeyboardCover } from './keyboardCover'
import { islandBridge } from './net/island'
import { openChatBus, openChatMessage } from './net/openChatBus'
import { panelPage } from './net/panel'
import { popoutChatId } from './net/popout'
import { missionFromPath } from './state/route'
import { followServerPrefs } from './state/uiPrefs'
import { applyAccent, applyTheme, cachedAccent, cachedTheme } from './theme'
import { holdTypingLayout } from './typingHold'
import './styles/index.css'

// The last chosen theme and color theme, before the first paint, so a dark or non-blue choice does not flash the
// default while the server answers.
applyTheme(cachedTheme() ?? 'system')
applyAccent(cachedAccent() ?? 'blue')
followKeyboardCover()
holdTypingLayout()
followServerPrefs({
  get: api.app.getUiPrefs,
  set: api.app.setUiPrefs,
  onChanged: api.app.onUiPrefsChanged,
  onStatus: api.connection.onStatus
})

// The worker's "open this chat" message is dropped by a page that is not listening yet, and a notification click can
// load the page, so this listens before React renders and the app picks the chat up once it subscribes.
// The worker is also registered on every normal app load (not island or popout pages) so Web Share Target works even
// when notifications are off.
const skipWorker = islandBridge !== null || popoutChatId !== null || panelPage || missionFromPath(location.pathname)?.popout === true
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', (e) => {
    const m = openChatMessage(e.data)
    if (m?.chatId) openChatBus.emit(m.chatId)
  })
  navigator.serviceWorker.startMessages?.()
  if (!skipWorker) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => undefined)
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppBoundary>
      <App />
    </AppBoundary>
    <TooltipLayer />
  </StrictMode>
)
