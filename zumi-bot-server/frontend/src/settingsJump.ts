import { landingLabels, type SettingsItem } from './state/settingsSearch'

/** How long a row that is still loading gets before the jump settles for its stand-in, or with none for the page's top. */
const WAIT_MS = 1500
const WAIT_ALONE_MS = 15_000 // past the 10 s Diagnostics gives a CLI to say its version
const HOLD_MS = 1500
const FOUND_MS = 2000

let stop = (): void => {}

const byTestId = (page: HTMLElement, id: string): HTMLElement | null => page.querySelector(`[data-testid="${CSS.escape(id)}"]`)

/** The label, heading or tab that reads exactly `text`. */
const byText = (page: HTMLElement, text: string): HTMLElement | null =>
  [...page.querySelectorAll<HTMLElement>('.set-label, .set-group, .set-subgroup')].find((el) => el.textContent?.trim() === text) ?? null

/** Shows and marks the item; returns what it marked. */
function land(el: HTMLElement, item: SettingsItem): HTMLElement {
  if (item.tab) el.click() // through the page's own guard, as a click on the tab is
  const fold = el.closest('details')
  if (fold) fold.open = true
  const row = item.tab ? el : (el.closest<HTMLElement>('.set-row, .set-block') ?? el)
  row.scrollIntoView({ block: 'center' })
  // Focus follows, so Tab goes on from the row; a row is no tab stop itself, before or after.
  if (row.tabIndex < 0 && !row.hasAttribute('tabindex')) {
    row.tabIndex = -1
    row.addEventListener('blur', () => row.removeAttribute('tabindex'), { once: true })
  }
  row.focus({ preventScroll: true })
  row.classList.remove('set-found')
  void row.offsetWidth // restarts the glow when the same row is picked twice
  row.classList.add('set-found')
  setTimeout(() => row.classList.remove('set-found'), FOUND_MS)
  return row
}

/**
 * Scrolls the open Settings page to an item and marks it. The section may still be mounting, or its rows waiting on the
 * server, so it watches the page for a moment; any key, click or scroll of the user's ends that, never moving the page
 * under them.
 */
export function jumpToSetting(item: SettingsItem): void {
  stop()
  const page = (): HTMLElement | null => document.querySelector(`[data-settings="${item.section}"]`)
  const labels = landingLabels(item)
  // The page's root counts as found for a section: there is nothing to mark, only its top to show.
  let row: HTMLElement | null = null
  const seek = (): boolean => {
    const root = page()
    if (!root) return false
    if (item.page) {
      root.scrollTo({ top: 0 })
      return true
    }
    const el = item.testId ? byTestId(root, item.testId) : byText(root, item.label)
    if (el) row = land(el, item)
    return el !== null
  }
  const settle = (): void => {
    const root = page()
    const el = root && labels.reduce<HTMLElement | null>((found, text) => found ?? byText(root, text), null)
    if (el) hold(land(el, { ...item, tab: undefined }))
    else {
      stop()
      root?.scrollTo({ top: 0 })
    }
  }
  let timer: ReturnType<typeof setTimeout>
  // Rows above it may still load and push it away, so it is put back in view until the page has settled.
  const hold = (found: HTMLElement | null): void => {
    row = found
    clearTimeout(timer)
    if (row) timer = setTimeout(() => stop(), HOLD_MS)
    else stop()
  }
  const watch = new MutationObserver(() => {
    if (row) row.scrollIntoView({ block: 'center' })
    else if (seek()) hold(row)
  })
  const giveUp = (): void => stop()
  const inputs = ['keydown', 'pointerdown', 'wheel'] as const
  stop = () => {
    stop = () => {}
    watch.disconnect()
    clearTimeout(timer)
    for (const t of inputs) window.removeEventListener(t, giveUp, true)
  }
  watch.observe(document.body, { childList: true, subtree: true })
  for (const t of inputs) window.addEventListener(t, giveUp, { capture: true, passive: true })
  timer = setTimeout(settle, labels.length > (item.testId ? 0 : 1) ? WAIT_MS : WAIT_ALONE_MS)
  if (seek()) hold(row)
}
