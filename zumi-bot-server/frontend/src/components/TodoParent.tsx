import { useState } from 'react'
import type { TodoItem } from '@zumibot/shared/todos'
import { parentOptions } from '../state/todoBoard'
import type { CardEdits } from '../useCardEdits'
import { Dialog } from './Dialog'
import { SearchSelect } from './SearchSelect'

/** Picks the main task a card goes under. The move shows at once; a refused one goes back with the app's toast. */
export function MakeSubtaskDialog({
  item,
  items,
  edits,
  onClose
}: {
  item: TodoItem
  items: readonly TodoItem[]
  edits: CardEdits
  onClose: () => void
}) {
  const [parentId, setParentId] = useState('')
  const options = parentOptions(items, item.id)
  const save = (): void => {
    edits.setParent(item, parentId)
    onClose()
  }
  return (
    <Dialog title="Make a subtask" onClose={onClose} testId="todo-parent-dialog">
      {options.length === 0 ? (
        <p className="todo-card-hint">There is no other open task to put this one under.</p>
      ) : (
        <>
          <p className="todo-card-hint">“{item.text}” moves into the Subtasks list of the task you choose.</p>
          <div className="todo-parent-pick">
            <SearchSelect className="field" data-testid="todo-parent-select" value={parentId} aria-label="Main task" onChange={setParentId}>
              <option value="" disabled>
                Choose a task…
              </option>
              {options.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.text}
                </option>
              ))}
            </SearchSelect>
            <button type="button" className="btn small primary" data-testid="todo-parent-save" disabled={parentId === ''} onClick={save}>
              Make subtask
            </button>
          </div>
        </>
      )}
    </Dialog>
  )
}
