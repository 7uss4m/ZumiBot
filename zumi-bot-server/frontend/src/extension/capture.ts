import { WEB_PICK_CAPS } from '@zumibot/shared/webPick'
import { cropOf, type PagePick } from '../state/webPick'

const dataUrl = (b: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(r.result as string)
    r.onerror = () => reject(new Error('unreadable picture'))
    r.readAsDataURL(b)
  })

/**
 * The picked element's picture, cut here from Chrome's capture of the tab: the rest of the page is dropped at once and never
 * leaves this function. Null when the tab is no longer the one in front (another page would be in the picture).
 */
export async function shoot(tabId: number, got: PagePick): Promise<string | null> {
  const before = await chrome.tabs.get(tabId)
  if (!before.active) return null
  const whole = await chrome.tabs.captureVisibleTab(before.windowId, { format: 'png' })
  if (!(await chrome.tabs.get(tabId)).active) return null
  const bitmap = await createImageBitmap(await (await fetch(whole)).blob())
  try {
    // The capture spans the viewport with its scrollbar, which the page's own width leaves out.
    const { from, width, height } = cropOf(got.part, got.shotWidth, bitmap.width)
    for (let k = 1; k > 0.05; k /= 2) {
      const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * k)), Math.max(1, Math.round(height * k)))
      canvas.getContext('2d')!.drawImage(bitmap, from.x, from.y, from.width, from.height, 0, 0, canvas.width, canvas.height)
      const blob = await canvas.convertToBlob({ type: 'image/png' })
      if (blob.size <= WEB_PICK_CAPS.imageBytes) return await dataUrl(blob)
    }
    return null
  } finally {
    bitmap.close()
  }
}
