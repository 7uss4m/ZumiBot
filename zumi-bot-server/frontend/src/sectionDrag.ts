import type { DragEvent } from 'react'
import type { Spot } from './state/sidebarLayout'

// Dragging rows and section headers, shared by the Agents sidebar and the Routines and Workflows columns.

// A dragged agent or group carries its layout key under this type: it can move between sections.
export const ITEM_TYPE = 'application/x-zumibot-item'
// A dragged section header carries the section id.
export const SECTION_TYPE = 'application/x-zumibot-section'
export const NEW_SECTION_NAME = 'New section'

export const carries = (e: DragEvent, type: string): boolean => e.dataTransfer.types.includes(type)
export const newSectionId = (): string =>
  typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

/**
 * Where a dragged item lands: before the row under the pointer, or after it past the middle of its own line (an open
 * agent's chats, or a workflow's runs, count as after it). On a section header: into that section, first when open, last when closed. On a
 * list's empty space: last in it.
 */
export function itemSpot(e: DragEvent, lists: ReadonlyMap<string, readonly string[]>, collapsed: ReadonlySet<string>): Spot | null {
  const target = e.target as Element
  const head = target.closest<HTMLElement>('[data-section-head]')
  if (head) {
    const section = head.dataset.sectionHead ?? ''
    return { section, before: collapsed.has(section) ? null : (lists.get(section)?.[0] ?? null) }
  }
  const box = target.closest<HTMLElement>('[data-section-id]')
  if (!box) return null
  const section = box.dataset.sectionId || null
  const keys = lists.get(section ?? '') ?? []
  const item = target.closest<HTMLElement>('[data-item-key]')
  const i = item ? keys.indexOf(item.dataset.itemKey ?? '') : -1
  if (!item || i === -1) return { section, before: null }
  const r = (item.querySelector(':scope > .agent-line, :scope > .wf-row') ?? item).getBoundingClientRect()
  return { section, before: e.clientY < r.top + r.height / 2 ? keys[i] : (keys[i + 1] ?? null) }
}

/** The section a dragged section lands before: judged by the header of the section under the pointer; null for last. */
export function sectionSpot(e: DragEvent, ids: readonly string[]): string | null | undefined {
  const target = e.target as Element
  const block = target.closest<HTMLElement>('[data-section-block]')
  if (!block) return target.closest('[data-section-id=""]') ? null : undefined
  const i = ids.indexOf(block.dataset.sectionBlock ?? '')
  const r = (block.querySelector('[data-section-head]') ?? block).getBoundingClientRect()
  return e.clientY < r.top + r.height / 2 ? ids[i] : (ids[i + 1] ?? null)
}

/** What a drag in progress carries: an agent or group (its layout key), or a section. */
export type Drag = { item: string; section: null } | { item: null; section: string }
