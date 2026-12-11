import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { AppBoundary } from '../components/ErrorBoundary'
import { createGuestApi } from '../net/guestApi'
import { applyAccent, applyTheme, cachedAccent, cachedTheme } from '../theme'
import '../styles/index.css'
import { GuestApp } from './GuestApp'

// The theme this browser last chose (a guest has none: the OS decides), before the first paint.
applyTheme(cachedTheme() ?? 'system')
applyAccent(cachedAccent() ?? 'blue')

const api = createGuestApi()

// A half-open socket fires no close: after sleep or a network change the page would show connected while every call hangs.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') api.checkAlive()
})
window.addEventListener('online', () => api.checkAlive())

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppBoundary>
      <GuestApp api={api} />
    </AppBoundary>
  </StrictMode>
)
