// The desktop shell's own update (installers, not the server build); see docs/architecture/updates.md.
export type DesktopKind = 'deb' | 'appimage' | 'nsis' | 'manual'
export type DesktopUpdateState = 'idle' | 'checking' | 'available' | 'downloading' | 'installing' | 'failed'

export interface DesktopUpdateStatus {
  current: string
  latest: string | null
  kind: DesktopKind
  state: DesktopUpdateState
  error: string | null
  progress: number | null
}

export const DESKTOP_DOWNLOAD_URL = 'https://zumibot.run/#download'

// File names as electron-builder.yml writes them.
function installerName(version: string, kind: DesktopKind, arch: 'x64' | 'arm64'): string | null {
  if (kind === 'deb') return `ZumiBot_${version}_${arch === 'x64' ? 'amd64' : 'arm64'}.deb`
  if (kind === 'appimage') return `ZumiBot_${version}_${arch === 'x64' ? 'x86_64' : 'arm64'}.AppImage`
  if (kind === 'nsis') return arch === 'x64' ? `ZumiBot-Setup-${version}-x64.exe` : null
  return null
}

/** The installer for this version, kind and arch in a `sha256sum` list (hash lowercased), or null when it is not listed. */
export function pickInstaller(
  sums: string,
  version: string,
  kind: DesktopKind,
  arch: 'x64' | 'arm64'
): { file: string; sha256: string } | null {
  const want = installerName(version, kind, arch)
  if (want === null) return null
  for (const line of sums.split('\n')) {
    const m = /^([0-9a-fA-F]{64}) [ *](.+?)\r?$/.exec(line)
    if (m && m[2] === want) return { file: want, sha256: m[1].toLowerCase() }
  }
  return null
}
