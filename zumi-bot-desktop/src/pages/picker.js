const pages = window.zumibotPages
const form = document.getElementById('form')
const url = document.getElementById('url')
const port = document.getElementById('port')
const portRow = document.getElementById('port-row')
const portValue = document.getElementById('port-value')
const urlRow = document.getElementById('url-row')
const localCard = document.getElementById('local-card')
const localInput = localCard.querySelector('input')
const localNote = document.getElementById('local-note')
const addTitle = document.getElementById('add-title')
const addSection = document.getElementById('add-section')
const showAdd = document.getElementById('show-add')
const cancelAdd = document.getElementById('cancel-add')
// With servers listed, the add form waits behind a button so the list (and Done) fit the window.
let adding = false
const showAddForm = (open) => {
  adding = open
  addSection.hidden = listing.hidden ? false : !open
  showAdd.hidden = listing.hidden || open
  showAdd.setAttribute('aria-expanded', open ? 'true' : 'false')
  cancelAdd.hidden = listing.hidden
}
// Cancel folds the form back and hands focus to the button that opened it.
const closeAddForm = () => {
  url.value = ''
  clearError()
  showAddForm(false)
  showAdd.focus()
}
showAdd.addEventListener('click', () => {
  showAddForm(true)
  form.querySelector('input[name="kind"]:not(:disabled)')?.focus()
})
const error = document.getElementById('error')
const go = document.getElementById('go')
const list = document.getElementById('list')
const listing = document.getElementById('listing')
const done = document.getElementById('done')
const kind = () => form.elements.kind.value

let localNoteText = localNote.textContent

const clearError = () => {
  error.textContent = ''
  url.removeAttribute('aria-invalid')
  port.removeAttribute('aria-invalid')
}
const sync = () => {
  urlRow.hidden = kind() !== 'vps'
  portRow.hidden = kind() !== 'local'
  clearError()
}
form.addEventListener('change', sync)
port.addEventListener('input', () => {
  portValue.textContent = port.value
})

// On Windows the local server runs inside WSL2, which the user sets up first.
pages.localKind().then((k) => {
  if (k !== 'wsl') return
  localNoteText = 'Run the server in WSL2 on this computer. Needs WSL2 with Node.js 22 and Claude Code installed inside it.'
  if (!localInput.disabled) localNote.textContent = localNoteText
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
  // Arrows drawn as SVG: the ↑ ↓ characters fall back to a color emoji font on some systems.
  const arrow = (d) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('viewBox', '0 0 16 16')
    svg.setAttribute('aria-hidden', 'true')
    svg.setAttribute('class', 'arrow')
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    p.setAttribute('d', d)
    svg.appendChild(p)
    return svg
  }
  const mk = (text, label, disabled, fn) => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'secondary small'
    b.appendChild(arrow(text === '↑' ? 'M8 13V3M4 7l4-4 4 4' : 'M8 3v10M4 9l4 4 4-4'))
    b.setAttribute('aria-label', `${label} ${s.label}`)
    b.disabled = disabled
    b.addEventListener('click', fn)
    buttons.appendChild(b)
  }
  mk('↑', 'Move up', i === 0, () => change(s.id, () => pages.moveServer(s.id, i - 1)))
  mk('↓', 'Move down', i === count - 1, () => change(s.id, () => pages.moveServer(s.id, i + 1)))
  // Remove asks once in place: a second click within a few seconds removes. Removing this computer's server also stops it.
  const remove = document.createElement('button')
  remove.type = 'button'
  remove.className = 'secondary small'
  remove.textContent = 'Remove'
  remove.setAttribute('aria-label', `Remove ${s.label}`)
  let armed = null
  const disarm = () => {
    clearTimeout(armed)
    armed = null
    remove.textContent = 'Remove'
    remove.classList.remove('danger')
    remove.setAttribute('aria-label', `Remove ${s.label}`)
  }
  remove.addEventListener('click', () => {
    if (!armed) {
      remove.textContent = s.kind === 'local' ? 'Stop and remove?' : 'Remove?'
      remove.classList.add('danger')
      remove.setAttribute('aria-label', `Confirm: remove ${s.label}`)
      armed = setTimeout(disarm, 4000)
      return
    }
    disarm()
    void change(s.id, () => pages.removeServer(s.id))
  })
  remove.addEventListener('blur', disarm)
  buttons.appendChild(remove)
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
  addTitle.hidden = !any
  document.body.classList.toggle('manager-open', any)
  showAddForm(adding)
  // First run's button continues; in the manager the form opens only on request, so its button adds.
  go.textContent = any ? 'Add server' : 'Continue'
  document.getElementById('title').textContent = any ? 'Servers' : 'Where should ZumiBot run?'
  document.getElementById('subtitle').textContent = any
    ? 'The servers this window can show.'
    : "Pick a place for ZumiBot's server. Most people start on this computer."
  // Only one server can run on this computer: say so before the user tries, not after.
  const hasLocal = servers.some((s) => s.kind === 'local')
  localInput.disabled = hasLocal
  localNote.textContent = hasLocal ? 'Already in your list. Only one server can run on this computer.' : localNoteText
  if (hasLocal && localInput.checked) {
    form.elements.kind.value = 'vps'
    sync()
  }
}

form.addEventListener('submit', async (e) => {
  e.preventDefault()
  if (busy) return
  busy = true
  go.disabled = cancelAdd.disabled = true
  const label = go.textContent
  go.textContent = kind() === 'vps' ? 'Connecting…' : 'Starting…'
  clearError()
  try {
    // A bare host means https (the field asks for an address, not a URL lesson).
    const raw = url.value.trim()
    const address = raw === '' || /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`
    const res = await pages.addServer(kind() === 'vps' ? { kind: 'vps', url: address } : { kind: 'local', port: Number(port.value) })
    if (!res.ok) {
      error.textContent = res.error ?? 'Could not use that server.'
      const field = kind() === 'vps' ? url : port
      field.setAttribute('aria-invalid', 'true')
      if (field === port) portRow.open = true
      field.focus()
    } else {
      url.value = ''
      showAddForm(false)
    }
  } finally {
    busy = false
    go.disabled = cancelAdd.disabled = false
    go.textContent = label
  }
  await refresh()
})

done.addEventListener('click', () => pages.closeManager())
document.getElementById('help').addEventListener('click', () => pages.help('connect'))
cancelAdd.addEventListener('click', closeAddForm)
// Esc folds an open add form first, then leaves the manager like Done; first run has nowhere to go back to.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || done.hidden) return
  if (adding) closeAddForm()
  else pages.closeManager()
})
refresh()

// The switch shortcut is Cmd+Shift+S on a Mac (switchTrigger.ts).
if (/Mac/.test(navigator.platform)) for (const k of document.querySelectorAll('.switch-key')) k.textContent = 'Cmd+Shift+S'
