// Agent-facing fixes for these hostMissing names live in desktopPrompt.ts.
const fixes = new Map([
  ['a desktop session', 'Sign in to your Linux desktop and open ZumiBot there.'],
  ['GNOME 45 to 49', 'Sign out and choose an X11 session such as Ubuntu on Xorg at sign-in.'],
  ['Python 3 with GObject (python3-gi)', 'Install the python3-gi package.']
])
const extension = 'the GNOME helper extension'

export function myComputerLine(m: { missing: string[] } | undefined): {
  text: string
  command: string | null
  warning: string | null
} | null {
  if (!m) return null
  const { missing } = m
  if (missing.length === 0) return { text: 'My computer: ready', command: null, warning: null }

  const needsExtension = missing.includes(extension)
  const text =
    missing.length === 1 && needsExtension
      ? 'My computer: needs the GNOME helper extension.'
      : `My computer: unavailable (missing: ${missing.join(', ')})`
  const steps = [...new Set(missing.map((reason) => fixes.get(reason)).filter(Boolean))]
  if (needsExtension && missing.includes('cua-driver')) steps.unshift('Install cua-driver first.')
  if (needsExtension) steps.push('Run this, then sign out and in once.')
  return {
    text: [text, ...steps].join(' '),
    command: needsExtension ? '~/.cua-driver/packages/current/wayland-helper/install.sh' : null,
    warning: needsExtension ? 'This extension lets any program running as you take screenshots and switch windows without asking.' : null
  }
}
