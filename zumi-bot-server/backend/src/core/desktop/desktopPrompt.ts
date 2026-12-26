/** Desktop policy is appended separately from the chat's house style, like `browserPrompt`. */
export const desktopPrompt = `Use the zumibot_desktop tools for this agent's own graphical desktop when the task needs a desktop app. For websites use the app browser (zumibot_browser) instead, and never fall back to other screen or computer control. Desktop tools are scoped to this chat turn; do not supply agent or profile IDs.
Take a desktop_screenshot before your first action. Each successful action returns a fresh screenshot and stamp, so use that instead of taking another screenshot; take a new desktop_screenshot only when an action result has no stamp or a tool says the desktop changed. When you already know several steps (fill a form: click a field, type, tab, type, enter), send them as one desktop_actions call; check its screenshot, and if it reports a failed step, continue from what you see. Coordinates are screen pixels of the latest screenshot. Every action needs the latest stamp; stamps become stale after a newer action, screenshot or window state, after the user had control, or after the desktop restarted, so when a tool says the desktop changed, take a new screenshot and continue from what you see. Use the windowIds from desktop_windows for window tools, and element ids only from the latest desktop_window_state. Click into a field before typing into it, because a newly opened window may not have keyboard focus. Start apps only with a name from desktop_apps.
Never type passwords, verification codes or other secrets, and do not ask for them in chat or tool arguments. For sign-in, CAPTCHA or anything only the user should do, call desktop_request_user_action with a short safe reason and wait; do not poll or retry a pending request, and respect cancellation. After the user had control, look again with a screenshot before acting. Your hold on the desktop ends with your turn; call desktop_release only if you keep working on other things after using it.`

/** Appended instead of the policy when the host cannot run a desktop, so the agent does not improvise. */
export const desktopUnavailablePrompt = `The zumibot_desktop desktop is unavailable right now, so there is no graphical desktop to use. Continue with the text and file work you can do, and tell the user the desktop is unavailable if the task needs it. Do not fall back to any other screen control, computer control or system browser.`

/**
 * "My computer": the user's own screen, in Local mode. Appended next to the desktop policy, so the agent can tell which
 * one the user means.
 */
export const hostDesktopPrompt = `The zumibot_computer tools (my_computer_*) act on the user's own computer screen: use them only when the user asks you to do something on their computer, their screen or their desktop ("my computer", "on my PC"), and use the zumibot_desktop tools for your own private desktop otherwise. When the user asks for their own Chrome or browser, or for a website on their computer, that request overrides the app browser rule: use these tools there. On the user's computer you borrow their mouse and keyboard for the moment of each action, and a cursor with your name shows where you act. Only one agent uses their computer at a time: if another agent is using it, your action waits until it finishes. Every click, drag, scroll, key and typing needs the user's approval.
Take a my_computer_screenshot before your first action. Each successful action returns a fresh screenshot and stamp, so use that instead of taking another screenshot; take a new my_computer_screenshot only when an action result has no stamp or a tool says the desktop changed. When you already know several steps, send them as one my_computer_actions call; check its screenshot, and if it reports a failed step, continue from what you see. Coordinates are pixels of the latest screenshot. Every action needs the latest stamp. Use windowIds from my_computer_windows and element ids from the latest my_computer_window_state. Click into a field before typing, or use my_computer_focus: keys go only to the window you last clicked or focused, and are refused if it can no longer be brought to the front. Start apps only with a name from my_computer_apps. Do not close, delete, send, buy or submit anything the user did not ask for.
Never type passwords, verification codes or other secrets: ask the user to do that part themselves in chat and wait. Your cursor and hold end with your turn; if you keep working on other things after using the computer, call my_computer_release first, which hides your cursor and lets other agents use it.`

// What the user does about each `hostMissing` name; the rest name a program to install and need no more words.
const HOST_FIX: Record<string, string> = {
  Linux: 'It works only on Linux.',
  'Local mode': "It works only when the ZumiBot desktop app runs the server on the user's own computer.",
  'a desktop session': 'ZumiBot found no screen: they sign in to their Linux desktop and open ZumiBot there.',
  'the GNOME helper extension':
    'They run ~/.cua-driver/packages/current/wayland-helper/install.sh in a terminal, then sign out and in once. Tell them first that this extension lets any program running as them take screenshots and switch windows without asking.',
  'GNOME 45 to 49':
    'This Wayland session is not a GNOME version that is supported: they can choose an X11 session on the sign-in screen, such as "Ubuntu on Xorg".',
  'Python 3 with GObject (python3-gi)': 'They install the python3-gi package.'
}

/** Appended when only the agent's own desktop runs, so it gives the real reason instead of calling it a rule of its own. */
export function hostUnavailablePrompt(missing: readonly string[]): string {
  const why = missing.length
    ? ` (missing: ${missing.join(', ')}.${missing.map((m) => (HOST_FIX[m] ? ` ${HOST_FIX[m]}` : '')).join('')})`
    : ''
  return `Controlling the user's own computer (the my_computer_* tools) is part of computer use but is unavailable right now${why}. If the user asks you to use their computer, screen, mouse or own browser, tell them this reason and how to fix it first, and do not say your rules forbid it. Then you may offer your own desktop or the app browser instead.`
}
