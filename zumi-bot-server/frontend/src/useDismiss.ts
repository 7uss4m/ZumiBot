import { useEffect, useRef, type RefObject } from 'react'
import { claimMenu } from './state/openMenus'

/**
 * Closes an open popup menu on any mousedown, window blur or Escape. The menu and its toggle
 * stop mousedown propagation so their own clicks still land. `container` is the popup (or its
 * wrapper) so any nested menu opened from inside it leaves this popup open.
 */
export function useDismiss(open: boolean, close: () => void, container: RefObject<HTMLElement | null>): void {
  const onClose = useRef(close)
  onClose.current = close
  useEffect(() => {
    if (!open) return
    const dismiss = (): void => onClose.current()
    const release = claimMenu(dismiss, {
      anchor: container.current,
      contains: (node) => container.current?.contains(node) ?? false
    })
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') dismiss()
    }
    window.addEventListener('mousedown', dismiss)
    window.addEventListener('blur', dismiss)
    window.addEventListener('keydown', onKey)
    return () => {
      release()
      window.removeEventListener('mousedown', dismiss)
      window.removeEventListener('blur', dismiss)
      window.removeEventListener('keydown', onKey)
    }
  }, [open, container])
}
