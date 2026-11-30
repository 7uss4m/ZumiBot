const api = window.zumibotPages
const list = document.getElementById('list')
const empty = document.getElementById('empty')
const share = document.getElementById('share')
const cancel = document.getElementById('cancel')
let chosen = null
let sent = false

// One answer only: the window closes right after it.
const answer = (id) => {
  if (sent) return
  sent = true
  share.disabled = cancel.disabled = true
  void api.screenPick(id)
}

function card(source) {
  const label = document.createElement('label')
  label.className = 'source'
  const input = document.createElement('input')
  input.type = 'radio'
  input.name = 'source'
  input.value = source.id
  input.addEventListener('change', () => {
    chosen = source.id
    share.disabled = false
  })
  const thumb = document.createElement('span')
  thumb.className = 'thumb'
  if (source.thumbnail) {
    const img = document.createElement('img')
    img.src = source.thumbnail
    img.alt = ''
    img.width = 320
    img.height = 180
    thumb.append(img)
  }
  const name = document.createElement('span')
  name.className = 'name'
  name.textContent = source.name // a window title is page text: never markup
  name.title = source.name
  label.append(input, thumb, name)
  label.addEventListener('dblclick', () => answer(source.id))
  return label
}

function section(title, sources) {
  if (sources.length === 0) return
  const h = document.createElement('h2')
  h.textContent = title
  const grid = document.createElement('div')
  grid.className = 'grid'
  for (const s of sources) grid.append(card(s))
  list.append(h, grid)
}

api.screenSources().then((sources) => {
  section(
    'Screens',
    sources.filter((s) => s.kind === 'monitor')
  )
  section(
    'Windows',
    sources.filter((s) => s.kind === 'window')
  )
  empty.hidden = sources.length > 0
  list.hidden = sources.length === 0
})

share.addEventListener('click', () => {
  if (chosen) answer(chosen)
})
cancel.addEventListener('click', () => answer(null))
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') answer(null)
  // Enter shares the picked screen, as double-clicking it does.
  else if (e.key === 'Enter' && chosen && !share.disabled && e.target?.name === 'source') answer(chosen)
})
