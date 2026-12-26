import type { TabOffer, TabRequestStatus } from '@zumibot/shared/webTab'

// The tab beside the side panel, as the message box shows it (docs/architecture/chrome-extension.md).

export interface PanelTab {
  /** The extension speaks of tabs at all: an older download never does, and then there is no chip. */
  known: boolean
  offer: TabOffer | null
  /** ✕ on the chip: until the message is sent, or the tab changes. */
  off: boolean
}
export const noPanelTab: PanelTab = { known: false, offer: null, off: false }

export const tabOffered = (s: PanelTab, offer: TabOffer | null): PanelTab => ({
  known: true,
  offer,
  off: s.off && offer !== null && offer.key === s.offer?.key
})
export const tabToSend = (s: PanelTab): TabOffer | null => (s.off ? null : s.offer)
export const tabSent = (s: PanelTab): PanelTab => (s.off ? { ...s, off: false } : s)

export type TabChipView = { state: 'on' | 'off'; site: string } | { state: 'ask' }
export function tabChip(s: PanelTab): TabChipView | null {
  if (!s.known) return null
  return s.offer ? { state: s.off ? 'off' : 'on', site: new URL(s.offer.origin).host } : { state: 'ask' }
}

export const TAB_OUTCOME: Record<TabRequestStatus, string> = {
  pending: '',
  allowed: 'Allowed for this reply.',
  denied: 'Denied.',
  expired: 'No answer in time.',
  interrupted: 'The reply ended before an answer.'
}
