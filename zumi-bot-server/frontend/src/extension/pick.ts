import { COMPUTED_STYLE_PROPS, STYLE_VALUE_MAX, readPick, readTag } from '@zumibot/shared/pickRead'
import { pageOf, visiblePart, type PickRect } from '@zumibot/shared/picks'
import { maskUrls, ownLimits, type PageElement, type PagePick } from '../state/webPick'

// Runs in the page (isolated world) only after the user clicked the ZumiBot icon there. It draws an outline, reads the one
// element the user clicks, and is gone. Nothing leaves the page here: the panel gets the answer and shows it first.

interface Picker {
  start(): Promise<PagePick | null>
  cancel(): void
  /** Gives the page its clicks back at once: the next pick must not lose its press to the last one. */
  release(): void
}
declare global {
  // eslint-disable-next-line no-var
  var __zumibotPick: Picker | undefined
}

const SWALLOW_MS = 1000
const PRESSES = [
  'pointerdown',
  'mousedown',
  'pointerup',
  'mouseup',
  'click',
  'auxclick',
  'dblclick',
  'contextmenu',
  'touchstart',
  'touchend'
]

function overlay(): { move(rect: PickRect | null, label: string): void; at(x: number, y: number): Element | null; remove(): void } {
  const host = document.createElement('div')
  host.style.cssText =
    'all:initial;position:fixed;inset:0;width:100vw;height:100vh;border:0;padding:0;margin:0;background:none;z-index:2147483647'
  // Closed, so the page's scripts cannot read or restyle it.
  const root = host.attachShadow({ mode: 'closed' })
  // A constructed sheet: a page's own Content-Security-Policy may refuse a <style>.
  const css = new CSSStyleSheet()
  css.replaceSync(`
    .shield { position: fixed; inset: 0; cursor: crosshair }
    .box { position: fixed; box-sizing: border-box; border: 2px solid #2563eb; background: rgb(37 99 235 / .14); border-radius: 3px; pointer-events: none }
    .tag { position: fixed; max-width: 60vw; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; pointer-events: none;
      font: 12px/1.6 system-ui, sans-serif; color: #fff; background: #1d4ed8; border-radius: 4px; padding: 1px 7px }`)
  root.adoptedStyleSheets = [css]
  const shield = document.createElement('div')
  shield.className = 'shield'
  const box = document.createElement('div')
  box.className = 'box'
  const tag = document.createElement('div')
  tag.className = 'tag'
  box.hidden = tag.hidden = true
  root.append(shield, box, tag)
  document.documentElement.append(host)
  // The top layer, so a page's own dialog does not cover the outline.
  try {
    host.popover = 'manual'
    host.showPopover()
  } catch {
    // An old page mode without popovers: the z-index does.
  }
  return {
    move(rect, label) {
      box.hidden = tag.hidden = rect === null
      if (!rect) return
      box.style.left = `${rect.x}px`
      box.style.top = `${rect.y}px`
      box.style.width = `${rect.width}px`
      box.style.height = `${rect.height}px`
      tag.textContent = label
      tag.style.left = `${rect.x}px`
      tag.style.top = `${rect.y >= 24 ? rect.y - 24 : Math.min(rect.y + rect.height + 4, innerHeight - 24)}px`
    },
    // The shield takes the pointer from frames and disabled buttons, which would swallow it; it steps aside for the lookup.
    at(x, y) {
      host.style.pointerEvents = 'none'
      shield.style.pointerEvents = 'none'
      let el = document.elementFromPoint(x, y)
      for (;;) {
        const inner: Element | null = (el && (chrome.dom?.openOrClosedShadowRoot(el) ?? el.shadowRoot)?.elementFromPoint(x, y)) ?? null
        if (!inner || inner === el) break
        el = inner
      }
      host.style.pointerEvents = ''
      shield.style.pointerEvents = ''
      return el === host ? null : el
    },
    remove: () => host.remove()
  }
}

const rectOf = (el: Element): PickRect => {
  const r = el.getBoundingClientRect()
  return { x: r.x, y: r.y, width: r.width, height: r.height }
}
const viewport = () => ({
  width: document.documentElement.clientWidth || innerWidth,
  height: document.documentElement.clientHeight || innerHeight
})

function read(el: Element): PagePick | null {
  const page = pageOf(location.href)
  const rect = rectOf(el)
  const view = viewport()
  const part = visiblePart(rect, view)
  if (!page || !part) return null
  const computed = getComputedStyle(el)
  const style: Record<string, string> = {}
  for (const prop of COMPUTED_STYLE_PROPS) style[prop] = maskUrls(computed.getPropertyValue(prop)).slice(0, STYLE_VALUE_MAX)
  const one = (text: boolean): PageElement => readPick(el, ownLimits(text))
  return {
    page,
    box: { ...rect, scrollX, scrollY, viewportWidth: view.width, viewportHeight: view.height },
    part,
    shotWidth: innerWidth,
    style,
    withText: one(true),
    noText: one(false)
  }
}

const frames = (n: number): Promise<void> =>
  new Promise((resolve) => {
    // A hidden tab runs no frames: the panel's own check then refuses the shot.
    const t = setTimeout(resolve, 300)
    const step = (left: number): void => {
      if (left > 0) return void requestAnimationFrame(() => step(left - 1))
      clearTimeout(t)
      resolve()
    }
    step(n)
  })

function picker(): Picker {
  let end: ((v: PagePick | null) => void) | null = null
  let release = (): void => undefined
  return {
    cancel: () => end?.(null),
    release: () => release(),
    start() {
      end?.(null)
      release()
      return new Promise((resolve) => {
        const ui = overlay()
        const point = { x: -1, y: -1 }
        const draw = (): void => {
          const el = point.x < 0 ? null : ui.at(point.x, point.y)
          if (!el) return ui.move(null, '')
          const rect = rectOf(el)
          const { tag, className } = readTag(el, ownLimits(true))
          ui.move(rect, `${tag}${className ? `.${className}` : ''} ${Math.round(rect.width)}×${Math.round(rect.height)}`)
        }
        const stop = (e: Event): void => {
          e.preventDefault()
          e.stopImmediatePropagation()
        }
        const onMove = (e: PointerEvent): void => {
          if (!e.isTrusted) return
          point.x = e.clientX
          point.y = e.clientY
          draw()
        }
        const onPress = (e: Event): void => {
          // A page can make its own events, but never pick for the user.
          if (!e.isTrusted) return
          stop(e)
          if (e.type !== 'pointerdown' || !end || (e as PointerEvent).button !== 0) return
          const el = ui.at((e as PointerEvent).clientX, (e as PointerEvent).clientY)
          const got = el && read(el)
          if (got) finish(got)
        }
        const onKey = (e: KeyboardEvent): void => {
          if (!e.isTrusted || e.key !== 'Escape') return
          stop(e)
          finish(null)
        }
        // The shield sits over a page's inner scrollers, so the wheel is handed to the one under the pointer.
        const onWheel = (e: WheelEvent): void => {
          if (!e.isTrusted) return
          for (let el = ui.at(e.clientX, e.clientY); el; el = el.parentElement) {
            const s = getComputedStyle(el)
            const y = /auto|scroll/.test(s.overflowY) && el.scrollHeight > el.clientHeight
            const x = /auto|scroll/.test(s.overflowX) && el.scrollWidth > el.clientWidth
            if (el === document.documentElement || el === document.body || !(x || y)) continue
            el.scrollBy(e.deltaX, e.deltaY)
            break
          }
          requestAnimationFrame(() => end && draw())
        }
        const swallow = (on: boolean): void => {
          for (const t of PRESSES)
            window[on ? 'addEventListener' : 'removeEventListener'](t, onPress, { capture: true, passive: false } as never)
        }
        const finish = (got: PagePick | null): void => {
          end = null
          window.removeEventListener('pointermove', onMove, true)
          window.removeEventListener('keydown', onKey, true)
          window.removeEventListener('wheel', onWheel, true)
          window.removeEventListener('scroll', draw, true)
          ui.remove()
          // The rest of this press (mouseup, click) must not reach the page: it would follow the link just picked.
          if (got) setTimeout(release, SWALLOW_MS)
          else release()
          // Painted without the outline before the panel takes the picture.
          void frames(2).then(() => resolve(got))
        }
        end = finish
        window.addEventListener('pointermove', onMove, true)
        window.addEventListener('keydown', onKey, true)
        window.addEventListener('wheel', onWheel, { capture: true, passive: true })
        window.addEventListener('scroll', draw, true)
        release = () => swallow(false)
        swallow(true)
      })
    }
  }
}

// Injected before every pick: an older copy (the extension may have been reloaded) ends first.
globalThis.__zumibotPick?.cancel()
globalThis.__zumibotPick?.release()
const mine = picker()
globalThis.__zumibotPick = mine
// The panel holds this open while it waits: closing the panel takes the outline away.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'pick') port.onDisconnect.addListener(() => mine.cancel())
})
