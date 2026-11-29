import type { MenuItemConstructorOptions } from 'electron'

export function trayMenuTemplate(a: {
  open(): void
  sponsor(): void
  quit(): void
  /** The "Live listening" checkbox: the quick way to turn the wake word off for a meeting. */
  live?: { checked: boolean; toggle(): void }
}): MenuItemConstructorOptions[] {
  return [
    { label: 'Open', click: a.open },
    ...(a.live ? [{ label: 'Live listening', type: 'checkbox' as const, checked: a.live.checked, click: a.live.toggle }] : []),
    { label: 'Sponsor ZumiBot', click: a.sponsor },
    { type: 'separator' },
    { label: 'Quit', click: a.quit }
  ]
}
