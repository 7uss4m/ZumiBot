/**
 * One sidebar group: its label and the folder under `src/content/docs` it lists. Order here is the order shown, except that
 * groups marked `more` fold together under one More group at the end (in this order), so the top level stays short.
 */
export interface SidebarGroup {
  label: string
  directory: string
  more?: true
}

export const SIDEBAR: SidebarGroup[] = [
  { label: 'Get started', directory: 'get-started' },
  { label: 'Chatting', directory: 'chatting' },
  { label: 'Agents', directory: 'agents' },
  { label: 'Group rooms', directory: 'rooms' },
  { label: 'Projects & code', directory: 'projects' },
  { label: 'Automation', directory: 'automation' },
  { label: 'Voice', more: true, directory: 'voice' },
  { label: 'Connect', more: true, directory: 'connect' },
  { label: 'Agents at the computer', more: true, directory: 'computer' },
  { label: 'Safety & cost', directory: 'safety' },
  { label: 'Advanced engines', more: true, directory: 'engines' },
  { label: 'Desktop app', directory: 'desktop' },
  { label: 'Run your server', directory: 'server' }
]

export const MORE_LABEL = 'More'
