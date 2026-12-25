import type { Arm } from '../state/webPick'

// Content scripts share a page's process, so they must not be able to read the pairing token.
void chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })

// The click or the shortcut is what grants this one tab (activeTab). The panel does the rest; it sees neither, so it is told by storage.
const arm = (tab: chrome.Tab | undefined, now: boolean): void => {
  if (tab?.id === undefined) return
  // First and not awaited: Chrome opens a side panel only while the click is still being handled.
  chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => undefined)
  const arm: Arm = { tabId: tab.id, windowId: tab.windowId, at: Date.now(), now }
  void chrome.storage.session.set({ arm })
}
chrome.action.onClicked.addListener((tab) => arm(tab, false))
chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'pick') arm(tab, true)
})
