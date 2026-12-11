import { useState } from 'react'
import { NO_FOLDER_LABEL } from '@zumibot/shared/scratch'
import { api } from '../api'
import { folderName } from '../state/sidebarTree'
import { EditorIcon } from './EditorIcon'
import { FolderIcon } from './FolderIcon'
import { Glyph } from './Sidebar'

interface Props {
  /** The agent's saved name, for where the folder browser opens; null for an agent never saved. */
  agentName: string | null
  /** The form's `defaultFolder`; null is none. */
  folder: string | null
  onFolder: (folder: string | null) => void
}

/**
 * Agent Studio's Default folder card: where a new chat with the agent starts (its start screen's folder chip, voice chats and
 * channels), written as `defaultFolder:` on Save. None keeps today's start: a fresh folder of its own.
 */
export function DefaultFolderCard({ agentName, folder, onFolder }: Props) {
  const [error, setError] = useState<string | null>(null)
  const choose = (): void => {
    setError(null)
    api.app.pickFolder(agentName).then(
      (cwd) => {
        if (cwd !== null) onFolder(cwd)
      },
      (e: unknown) => setError(e instanceof Error ? e.message : String(e))
    )
  }
  return (
    <section className="card" aria-labelledby="card-default-folder">
      <header className="card-head">
        <FolderIcon />
        <h3 className="card-title" id="card-default-folder">
          Default folder
        </h3>
        <span className="card-meta">New chats</span>
      </header>
      <span className="rt-folder-pick">
        <button
          type="button"
          className="rt-pill rt-pick"
          data-testid="agent-default-folder"
          data-tip={folder ?? 'A new, empty folder for each chat. Choose a folder to start every new chat there.'}
          onClick={choose}
        >
          <FolderIcon />
          <span>{folder !== null ? folderName(folder) : NO_FOLDER_LABEL}</span>
        </button>
        {folder !== null && (
          <button
            type="button"
            className="rt-folder-clear"
            data-testid="agent-default-folder-clear"
            aria-label="No default folder"
            data-tip="No default folder: each new chat gets a fresh folder of its own"
            onClick={() => onFolder(null)}
          >
            <Glyph name="close" />
          </button>
        )}
      </span>
      {folder !== null && (
        <div className="hint mono" data-testid="agent-default-folder-path">
          <EditorIcon name="file" />
          {folder}
        </div>
      )}
      {error && <div className="field-error">{error}</div>}
      <p className="card-note">
        A new chat with this agent starts in this folder; you can still pick another one, or none, before you send. Without one, each
        chat gets a fresh, empty folder.
      </p>
    </section>
  )
}
