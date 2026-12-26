import { BTW_NAME, BTW_DESCRIPTION } from '@zumibot/shared/btw'
import { RUN_WORKFLOW_NAME, RUN_WORKFLOW_DESCRIPTION } from '@zumibot/shared/runWorkflow'
import { LATER_NAME, LATER_DESCRIPTION } from '@zumibot/shared/later'
import { AUTOPILOT_NAME, AUTOPILOT_DESCRIPTION } from '@zumibot/shared/autopilot'
import { REMIND_NAME, REMIND_DESCRIPTION } from '@zumibot/shared/reminders'
import { LEARN_NAME, LEARN_DESCRIPTION } from '@zumibot/shared/learn'
import { REMEMBER_NAME, REMEMBER_DESCRIPTION } from '@zumibot/shared/remember'
import { REACH_GOAL_NAME, REACH_GOAL_DESCRIPTION } from '@zumibot/shared/reachGoal'
import { TODO_NAME } from '@zumibot/shared/todos'
import type { AgentCommand } from '@zumibot/shared/commands'
import { TODO_DESCRIPTION } from './commandInput'

export interface ShortcutEntry {
  keys: string[][]
  label: string
}
export interface ShortcutSection {
  name: string
  entries: ShortcutEntry[]
}
const entry = (label: string, ...keys: string[][]): ShortcutEntry => ({ label, keys })
export const BUILTIN_COMMAND_SECTION: ShortcutSection = {
  name: '/ commands',
  entries: [
    entry(BTW_DESCRIPTION + ' · single chats with side-question support', ['/' + BTW_NAME]),
    entry(TODO_DESCRIPTION + ' · agents with to-do tools', ['/' + TODO_NAME]),
    entry(RUN_WORKFLOW_DESCRIPTION + ' · where workflows are offered', ['/' + RUN_WORKFLOW_NAME]),
    entry(LATER_DESCRIPTION + ' · existing chats; unavailable in island', ['/' + LATER_NAME]),
    entry(REMIND_DESCRIPTION + ' · chat composer', ['/' + REMIND_NAME]),
    entry(LEARN_DESCRIPTION + ' · single chats with learning enabled', ['/' + LEARN_NAME]),
    entry(REMEMBER_DESCRIPTION + ' · single chats with remembering enabled', ['/' + REMEMBER_NAME]),
    entry(REACH_GOAL_DESCRIPTION + ' · single chats only', ['/' + REACH_GOAL_NAME]),
    entry(AUTOPILOT_DESCRIPTION + ' · existing single chats with goal and later support', ['/' + AUTOPILOT_NAME])
  ]
}
export const SHORTCUT_SECTIONS: ShortcutSection[] = [
  {
    name: 'Anywhere',
    entries: [
      entry('Keyboard shortcuts', ['?']),
      entry('Command palette', ['Mod', 'K']),
      entry('Settings', ['Mod', ',']),
      entry('Hide or show the sidebar (wide window)', ['Mod', 'B']),
      entry('Back / forward through visited chats and pages (Mac: ⌘[ / ⌘])', ['Alt', 'ArrowLeft'], ['Alt', 'ArrowRight']),
      entry('Open chat in new window (sidebar / Archived)', ['Mod', 'Click'], ['Middle click'])
    ]
  },
  {
    name: 'Message box',
    entries: [
      entry('Send / steer running Claude reply (desktop)', ['Enter']),
      entry('Queue message', ['Mod', 'Enter']),
      entry('New line', ['Shift', 'Enter']),
      entry('Recall draft history', ['ArrowUp'], ['ArrowDown']),
      entry('Accept suggestion in empty box', ['Tab']),
      entry('Cancel reply quote', ['Escape'])
    ]
  },
  {
    name: 'Dialogs & menus',
    entries: [
      entry('Close dialog or menu', ['Escape']),
      entry('Move through suggestions / palette', ['ArrowUp'], ['ArrowDown']),
      entry('Pick suggestion', ['Enter'], ['Tab']),
      entry('Move five palette rows', ['PageUp'], ['PageDown']),
      entry('Move keyboard focus', ['Tab'], ['Shift', 'Tab'])
    ]
  },
  {
    name: 'Chat & side panel',
    entries: [
      entry('Close side panel (outside fields / menus)', ['Escape']),
      entry('Previous / next attachment (reversed in RTL)', ['ArrowLeft'], ['ArrowRight']),
      entry('Previous / next stop of a diff tour', ['ArrowLeft'], ['ArrowRight']),
      entry('Close file viewer', ['Escape'])
    ]
  },
  {
    name: 'To-dos',
    entries: [entry('Previous card (card drawer)', ['K'], ['ArrowLeft']), entry('Next card (card drawer)', ['J'], ['ArrowRight'])]
  },
  {
    name: 'Workflow canvas',
    entries: [
      entry('Save workflow', ['Mod', 'S']),
      entry('Select all', ['Mod', 'A']),
      entry('Duplicate selection', ['Mod', 'D']),
      entry('Undo', ['Mod', 'Z']),
      entry('Redo', ['Mod', 'Shift', 'Z'], ['Mod', 'Y']),
      entry('Run workflow', ['Mod', 'Enter']),
      entry('Group selection', ['Mod', 'G']),
      entry('Ungroup selection', ['Mod', 'Shift', 'G']),
      entry('Expand group', ['Alt', 'G']),
      entry('Collapse group', ['Alt', 'Shift', 'G']),
      entry('Add note', ['Shift', 'S']),
      entry('Add step', ['N']),
      entry('Pan mode', ['H']),
      entry('Zoom in', ['+'], ['=']),
      entry('Zoom out', ['-'], ['_']),
      entry('Reset zoom', ['0']),
      entry('Fit canvas', ['1']),
      entry('Delete selection', ['Delete'], ['Backspace']),
      entry('Clear selection', ['Escape']),
      entry('Rename selection', ['F2']),
      entry('Open selection', ['Enter']),
      entry('Navigate steps', ['ArrowLeft'], ['ArrowRight'], ['ArrowUp'], ['ArrowDown']),
      entry('Select all next / previous steps', ['Shift', 'ArrowRight'], ['Shift', 'ArrowLeft']),
      entry('Add to or remove from selection', ['Mod', 'Click']),
      entry('Pan', ['Space', 'Drag'], ['Mod', 'Drag'], ['Middle drag']),
      entry('Box select (editable, outside pan mode; plain drag also boxes on desktop)', ['Shift', 'Drag']),
      entry('Pan with plain drag (pan mode, touch or read-only)', ['Drag']),
      entry('Zoom', ['Mod', 'Wheel'])
    ]
  },
  {
    name: 'Whiteboard',
    entries: [
      entry('Delete selected shape', ['Delete'], ['Backspace']),
      entry('Undo', ['Mod', 'Z']),
      entry('Redo', ['Mod', 'Shift', 'Z'], ['Mod', 'Y']),
      entry('Finish label editing', ['Enter']),
      entry('Cancel label editing', ['Escape'])
    ]
  },
  BUILTIN_COMMAND_SECTION
]
export function agentCommandSection(commands: readonly Pick<AgentCommand, 'name' | 'description'>[]): ShortcutSection {
  return { name: "This agent's commands", entries: commands.map((c) => entry(c.description, ['/' + c.name])) }
}
export function chordLabel(chord: readonly string[], mac: boolean): string {
  return chord.map((k) => ({ Mod: mac ? '⌘' : 'Ctrl', Alt: mac ? '⌥' : 'Alt', Shift: mac ? '⇧' : 'Shift' })[k] ?? k).join(mac ? '' : '+')
}
export function filterSections(sections: readonly ShortcutSection[], query: string): ShortcutSection[] {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
  return sections
    .map((s) => ({
      ...s,
      entries: s.entries.filter((e) => {
        const text =
          `${s.name} ${e.label} ${e.keys.flat().join(' ')} ${e.keys.map((k) => chordLabel(k, false)).join(' ')} ${e.keys.map((k) => chordLabel(k, true)).join(' ')}`.toLowerCase()
        return words.every((w) => text.includes(w))
      })
    }))
    .filter((s) => s.entries.length > 0)
}

/** Engine lists change with the agent's installed skills and commands. */
export function engineCommandSection(commands: readonly { name: string; description: string }[]): ShortcutSection {
  return { name: 'Engine commands & skills', entries: commands.map((c) => entry(c.description, ['/' + c.name])) }
}
