const bridge = window.zumibotPages
const retry = document.getElementById('retry')
const forceRestart = document.getElementById('force-restart')
const switchServer = document.getElementById('switch')
const note = document.getElementById('retry-note')
const portFix = document.getElementById('port-fix')
const port = document.getElementById('port')
const usePort = document.getElementById('use-port')
const portError = document.getElementById('port-error')
const urlFix = document.getElementById('url-fix')
const urlInput = document.getElementById('url')
const useUrl = document.getElementById('use-url')
const urlError = document.getElementById('url-error')
let retryAt = null

// The status is a live region: it changes once per whole step, not every second, so a screen reader is not flooded.
function countdown() {
  if (retry.disabled) return
  if (retryAt === null) return
  const s = Math.max(0, Math.ceil((retryAt - Date.now()) / 1000))
  const text = s === 0 ? 'Trying again…' : s < 60 ? `ZumiBot tries again in ${s} s.` : `ZumiBot tries again in ${Math.ceil(s / 60)} min.`
  if (note.textContent !== text) note.textContent = text
}

bridge.getError().then((e) => {
  if (!e) return
  document.getElementById('title').textContent = e.title
  document.getElementById('message').textContent = e.message
  document.getElementById('detail').textContent = e.detail
  retryAt = e.retryAt
  countdown()
  setInterval(countdown, 1000)
  // A hosted server's address can be wrong or moved: offer to correct it here. For "can't find" it is the likely fix, so
  // it leads; for the other causes it is there but Retry stays first.
  if (e.address && e.kind !== 'offline' && e.kind !== 'crashed') {
    urlFix.hidden = false
    urlInput.value = e.address
    if (e.kind === 'address') {
      retry.classList.add('secondary')
      urlInput.focus()
      urlInput.select()
    } else {
      useUrl.classList.add('secondary')
      retry.focus() // Retry leads for these causes, so it gets the keyboard
    }
  } else if (e.kind !== 'port') retry.focus()
  if (e.kind === 'inUse') {
    forceRestart.hidden = false // the keyboard stays on Retry: a stray Enter must not cut off replies
    retry.classList.add('secondary')
  }
  if (e.kind === 'port' && e.port) {
    portFix.hidden = false
    retry.classList.add('secondary') // the new port is the fix; trying the same port again rarely is
    port.value = String(e.port < 65535 ? e.port + 1 : 4319)
    port.focus()
  }
})

// The page is replaced when the attempt ends, so the buttons stay off until then.
retry.addEventListener('click', () => {
  retry.disabled = true
  forceRestart.disabled = true
  retry.textContent = 'Trying…'
  note.textContent = 'Trying again…'
  bridge.retry()
})
forceRestart.addEventListener('click', async () => {
  forceRestart.disabled = true
  retry.disabled = true
  forceRestart.textContent = 'Restarting…'
  note.textContent = 'Stopping the other server. This can take a few seconds.'
  const res = await bridge.forceRestart()
  if (res.ok) return
  forceRestart.disabled = false
  retry.disabled = false
  forceRestart.textContent = 'Force stop and restart'
  note.textContent = res.error ?? 'Could not restart the server.'
  retryAt = null // or the countdown would replace the reason
})
switchServer.addEventListener('click', () => bridge.switchServer())
document.getElementById('help').addEventListener('click', () => bridge.help('troubleshoot'))

portFix.addEventListener('submit', async (e) => {
  e.preventDefault()
  usePort.disabled = true
  portError.textContent = ''
  port.removeAttribute('aria-invalid')
  const res = await bridge.setPort(Number(port.value))
  if (!res.ok) {
    usePort.disabled = false
    portError.textContent = res.error ?? 'Could not use that port.'
    port.setAttribute('aria-invalid', 'true')
    port.focus()
  }
  // On success this page goes away: the server starts on the new port.
})

urlFix.addEventListener('submit', async (e) => {
  e.preventDefault()
  // A bare host means https: the form asks for an address, not a URL lesson.
  const raw = urlInput.value.trim()
  const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`
  useUrl.disabled = true
  urlError.textContent = ''
  urlInput.removeAttribute('aria-invalid')
  const res = await bridge.setUrl(url)
  if (!res.ok) {
    useUrl.disabled = false
    urlError.textContent = res.error ?? 'Could not use that address.'
    urlInput.setAttribute('aria-invalid', 'true')
    urlInput.focus()
  }
  // On success this page goes away: the window opens the server at its new address.
})

// The switch shortcut is Cmd+Shift+S on a Mac (switchTrigger.ts).
if (/Mac/.test(navigator.platform)) for (const k of document.querySelectorAll('.switch-key')) k.textContent = 'Cmd+Shift+S'
