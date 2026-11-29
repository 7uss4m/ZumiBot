const pages = window.zumibotPages
const form = document.getElementById('form')
const url = document.getElementById('url')
const port = document.getElementById('port')
const portRow = document.getElementById('port-row')
const error = document.getElementById('error')
const go = document.getElementById('go')
const list = document.getElementById('list')
const listing = document.getElementById('listing')
const done = document.getElementById('done')
const kind = () => form.elements.kind.value

const sync = () => {
  url.hidden = kind() !== 'vps'
  portRow.hidden = kind() !== 'local'
  error.textContent = ''
}
form.addEventListener('change', sync)

// On Windows the local server runs inside WSL2, which the user sets up first.
pages.localKind().then((k) => {
  if (k !== 'wsl') return
  document.getElementById('local-note').textContent =
    'Run the server in WSL2 on this computer. Needs WSL2 with Node.js 22 and Claude Code installed inside it.'
})

// A row's last error, kept across the re-read so the message survives the redraw.
const rowErrors = new Map()
let busy = false

// One call at a time: each change re-reads the list, so two in flight would draw stale rows.
async function change(id, call) {
  if (busy) return
  busy = true
  try {
    const res = await call()
    if (res.ok) rowErrors.delete(id)
    else rowErrors.set(id, res.error ?? 'Could not change that server.')
  } finally {
    busy = false
  }
  await refresh()
}

function row(s, i, count) {
  const li = document.createElement('li')
  li.className = 'server'
  li.dataset.id = s.id

  const main = document.createElement('div')
  main.className = 'server-main'
  const name = document.createElement('input')
  name.className = 'name'
  name.type = 'text'
  name.value = s.label
  name.maxLength = 24
  name.setAttribute('aria-label', 'Server name')
  name.spellcheck = false
  name.addEventListener('change', () => change(s.id, () => pages.renameServer(s.id, name.value)))
  name.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') name.blur()
  })
  main.appendChild(name)
  if (s.home) {
    const tag = document.createElement('span')
    tag.className = 'tag'
    tag.textContent = 'Home'
    main.appendChild(tag)
  }
  const buttons = document.createElement('div')
  buttons.className = 'server-buttons'
  const mk = (text, label, disabled, fn) => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'secondary small'
    b.textContent = text
    b.setAttribute('aria-label', `${label} ${s.label}`)
    b.disabled = disabled
    b.addEventListener('click', fn)
    buttons.appendChild(b)
  }
  mk('↑', 'Move up', i === 0, () => change(s.id, () => pages.moveServer(s.id, i - 1)))
  mk('↓', 'Move down', i === count - 1, () => change(s.id, () => pages.moveServer(s.id, i + 1)))
  mk('Remove', 'Remove', false, () => change(s.id, () => pages.removeServer(s.id)))
  main.appendChild(buttons)
  li.appendChild(main)

  const origin = document.createElement('div')
  origin.className = 'origin'
  origin.textContent = s.origin
  li.appendChild(origin)

  const err = document.createElement('p')
  err.className = 'row-error'
  err.setAttribute('role', 'alert')
  err.textContent = rowErrors.get(s.id) ?? ''
  li.appendChild(err)
  return li
}

async function refresh() {
  const { servers } = await pages.servers()
  for (const id of rowErrors.keys()) if (!servers.some((s) => s.id === id)) rowErrors.delete(id)
  list.replaceChildren(...servers.map((s, i) => row(s, i, servers.length)))
  const any = servers.length > 0
  listing.hidden = !any
  done.hidden = !any // first run has nothing to go back to
  document.getElementById('title').textContent = any ? 'Servers' : 'Connect to a server'
  document.getElementById('subtitle').textContent = any
    ? 'The servers this window can show.'
    : 'ZumiBot runs on a server. Pick where yours lives.'
}

form.addEventListener('submit', async (e) => {
  e.preventDefault()
  if (busy) return
  busy = true
  go.disabled = true
  error.textContent = ''
  try {
    const res = await pages.addServer(kind() === 'vps' ? { kind: 'vps', url: url.value } : { kind: 'local', port: Number(port.value) })
    if (!res.ok) error.textContent = res.error ?? 'Could not use that server.'
    else url.value = ''
  } finally {
    busy = false
    go.disabled = false
  }
  await refresh()
})

done.addEventListener('click', () => pages.closeManager())
refresh()

// The switch shortcut is Cmd+Shift+S on a Mac (switchTrigger.ts).
if (/Mac/.test(navigator.platform)) for (const k of document.querySelectorAll('.switch-key')) k.textContent = 'Cmd+Shift+S'
