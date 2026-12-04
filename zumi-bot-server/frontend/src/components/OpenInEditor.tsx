import { createContext, useContext, useSyncExternalStore } from 'react'
import { api } from '../api'
import { absolutePath, editorTarget, vscodeUrl } from '../state/editorLink'
import { mobileDevice } from '../state/settings'

// A phone has no VS Code to open: the links stay off there.
const phone = typeof navigator !== 'undefined' && mobileDevice(navigator.userAgent, navigator.maxTouchPoints ?? 0)

/** The open chat's folder, for a tool's relative path (a Codex or ACP agent may give one). */
export const ChatFolderContext = createContext<string | null>(null)

function EditorIcon() {
  return (
    <svg
      className="glyph"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3" />
    </svg>
  )
}

/**
 * "Open in VS Code" for a file path: vscode://file locally, Remote - SSH on a VPS. Nothing while the server's mode is
 * unknown, on a phone, or for a path that is not absolute and has no folder to resolve against.
 */
export function OpenInEditor({ path, cwd = null, className }: { path: string; cwd?: string | null; className?: string }) {
  const target = useSyncExternalStore(editorTarget.subscribe, editorTarget.get)
  const folder = useContext(ChatFolderContext)
  if (phone || target === null) return null
  const abs = absolutePath(path, cwd ?? folder)
  const url = abs === null ? null : vscodeUrl(abs, target)
  if (url === null) return null
  const tip = target.kind === 'ssh' ? `Open in VS Code on ${target.host} (Remote - SSH)` : 'Open in VS Code'
  return (
    <a
      className={className ? `open-editor ${className}` : 'open-editor'}
      data-testid="open-in-editor"
      href={url}
      // The desktop shell opens a non-web link only through its window-open handler, which checks it is a VS Code one.
      {...(api.desktop ? { target: '_blank', rel: 'noreferrer' } : {})}
      aria-label={tip}
      data-tip={tip}
      onClick={(e) => e.stopPropagation()}
    >
      <EditorIcon />
    </a>
  )
}
