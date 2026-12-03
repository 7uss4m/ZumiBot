import { NO_FOLDER_LABEL } from '@zumibot/shared/scratch'
import { folderName } from '../state/sidebarTree'
import { FolderIcon } from './FolderIcon'
import { Glyph } from './Sidebar'

interface Props {
  /** The picked folder; '' is none, and each run then gets a fresh folder of its own (as a new chat with none does). */
  cwd: string
  testId: string
  hint: string
  onChoose: () => void
  onClear: () => void
}

/** A routine's or a workflow step's folder: the picker pill, and a clear button back to a fresh folder. */
export function FolderPick({ cwd, testId, hint, onChoose, onClear }: Props) {
  return (
    <div className="rt-fieldset">
      <span className="rt-label">Folder</span>
      <span className="rt-folder-pick">
        <button
          type="button"
          className="rt-pill rt-pick"
          data-testid={testId}
          data-tip={cwd || 'A new, empty folder for each run. Choose a folder to let the agent work on your files.'}
          onClick={onChoose}
        >
          <FolderIcon />
          <span>{cwd ? folderName(cwd) : NO_FOLDER_LABEL}</span>
        </button>
        {cwd && (
          <button
            type="button"
            className="rt-folder-clear"
            data-testid={`${testId}-clear`}
            aria-label="No folder"
            data-tip="No folder: each run gets a fresh folder of its own"
            onClick={onClear}
          >
            <Glyph name="close" />
          </button>
        )}
      </span>
      <span className="rt-hint rt-folder-hint">{hint}</span>
    </div>
  )
}
