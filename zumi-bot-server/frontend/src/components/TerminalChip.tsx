/**
 * The `>_` button in the pickers row, after the git chip: opens the side panel's Terminal for this chat (pressed while it
 * shows) and closes it again. Hidden when terminals are unavailable or off, or for a chat that gets none.
 */
export function TerminalChip({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      className={open ? 'picker set terminal-chip open' : 'picker set terminal-chip'}
      data-testid="chat-terminal"
      aria-pressed={open}
      aria-label={open ? 'Hide terminal' : 'Show terminal'}
      data-tip="Terminal"
      onClick={onToggle}
    >
      <span className="terminal-chip-prompt" aria-hidden="true">
        &gt;_
      </span>
    </button>
  )
}
