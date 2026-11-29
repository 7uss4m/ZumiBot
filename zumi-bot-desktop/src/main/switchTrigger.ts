export const SWITCH_SERVER_FLAG = '--switch-server'

interface KeyInput {
  type: string
  key: string
  control: boolean
  shift: boolean
  alt: boolean
  meta: boolean
  isAutoRepeat?: boolean
}

/** Ctrl+Shift+S (Cmd+Shift+S on a Mac): the way back to the picker when the connected site is not ZumiBot and has no "Switch server…". */
export function isSwitchShortcut(i: KeyInput, mac = false): boolean {
  const mod = mac ? i.meta && !i.control : i.control && !i.meta
  return i.type === 'keyDown' && !i.isAutoRepeat && mod && i.shift && !i.alt && i.key.toLowerCase() === 's'
}

export type FleetShortcut = { kind: 'switch' } | { kind: 'select'; index: number }

/** Ctrl/Cmd+1 to 9 pick a server, only when there are several; Ctrl+0 stays with zoom reset and Shift keeps layouts where Shift+digit types a symbol out of it. */
export function fleetShortcut(i: KeyInput, mac: boolean, many: boolean): FleetShortcut | null {
  if (isSwitchShortcut(i, mac)) return { kind: 'switch' }
  const mod = mac ? i.meta && !i.control : i.control && !i.meta
  if (!many || i.type !== 'keyDown' || i.isAutoRepeat || !mod || i.shift || i.alt) return null
  return /^[1-9]$/.test(i.key) ? { kind: 'select', index: Number(i.key) - 1 } : null
}

/** `zumibot --switch-server`, at startup or from a second launch. */
export function wantsSwitchServer(argv: readonly string[]): boolean {
  return argv.includes(SWITCH_SERVER_FLAG)
}
