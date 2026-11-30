const bridge = window.zumibotRail
const icons = document.getElementById('icons')
const SVG = 'http://www.w3.org/2000/svg'
const OLDER = 'Older server: update it to see its badges here.'

// Built with the DOM, never markup: labels and origins are typed by the user.
const svg = (paths) => {
  const el = document.createElementNS(SVG, 'svg')
  el.setAttribute('viewBox', '0 0 24 24')
  el.setAttribute('aria-hidden', 'true')
  for (const d of paths) {
    const p = document.createElementNS(SVG, 'path')
    p.setAttribute('d', d)
    el.appendChild(p)
  }
  return el
}
const mark = (cls, paths, title) => {
  const s = document.createElement('span')
  s.className = `badge mark ${cls}`
  s.title = title
  s.appendChild(svg(paths))
  return s
}

function describe(i) {
  const bits = [i.label]
  if (i.state === 'signin') bits.push('sign in needed')
  else if (i.state === 'unreachable') bits.push("can't be reached")
  else if (i.state === 'connecting') bits.push('connecting')
  if (i.waiting) bits.push(`${i.waiting} waiting`)
  if (i.unread) bits.push('unread chats')
  if (i.newMessages) bits.push('new message')
  if (i.running) bits.push('replying')
  if (i.state === 'older') bits.push('needs an update to show badges')
  return bits.join(', ')
}

function render(list) {
  const focused = document.activeElement?.dataset?.id
  icons.replaceChildren()
  for (const i of list) {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'icon'
    b.setAttribute('data-testid', 'rail-icon')
    b.dataset.id = i.id
    b.dataset.state = i.state
    b.setAttribute('aria-pressed', i.selected ? 'true' : 'false')
    b.setAttribute('aria-label', describe(i))
    // A native tooltip on purpose: this page is a 56px-wide view, and only the OS tooltip can show past its edge.
    b.title = i.state === 'older' ? `${i.label}\n${i.origin}\n${OLDER}` : `${i.label}\n${i.origin}`
    if (i.running) b.classList.add('running')
    const letters = document.createElement('span')
    letters.className = 'letters'
    letters.textContent = i.letters
    b.appendChild(letters)
    if (i.waiting) {
      const c = document.createElement('span')
      c.className = 'badge count'
      c.textContent = i.waiting
      b.appendChild(c)
    }
    if (i.unread) {
      const d = document.createElement('span')
      d.className = 'badge dot'
      b.appendChild(d)
    }
    if (i.newMessages) {
      b.appendChild(mark('mail', ['M4 6h16v12H4z', 'M4 7l8 6 8-6'], 'New message'))
    }
    if (i.state === 'older') {
      b.appendChild(mark('older', ['M12 19V5', 'M6 11l6-6 6 6'], OLDER))
    }
        if (i.state === 'signin') {
      b.appendChild(mark('lock', ['M6 11h12v9H6z', 'M8 11V8a4 4 0 0 1 8 0v3'], 'Sign in needed'))
    }
    b.addEventListener('click', () => bridge.select(i.id))
    icons.appendChild(b)
    if (i.id === focused) b.focus()
  }
}

document.getElementById('add').addEventListener('click', () => bridge.openManager())
bridge.onIcons(render)
bridge.ready()
