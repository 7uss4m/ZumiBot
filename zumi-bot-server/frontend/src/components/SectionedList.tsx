import { useCallback, useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react'
import { emptyLayout, SECTION_NAME_MAX, type SidebarLayout, type SidebarSection } from '@zumibot/shared/sidebarLayout'
import { coarsePointer } from '../media'
import { carries, ITEM_TYPE, itemSpot, NEW_SECTION_NAME, newSectionId, SECTION_TYPE, sectionSpot, type Drag } from '../sectionDrag'
import { listSectionsView } from '../state/listSections'
import {
  addSection,
  moveItem,
  moveSection,
  removeSection,
  renameSection,
  sectionOf,
  setSectionCollapsed,
  unassignedOrder,
  type Spot
} from '../state/sidebarLayout'
import { useDismiss } from '../useDismiss'
import { useFitInViewport } from '../useFitInViewport'
import type { StoredLayout } from '../useSidebarLayout'
import { MenuIcon } from './MenuIcon'
import { Glyph } from './Sidebar'

type Menu = { right: number; top: number; above: number } & ({ item: string; name: string } | { section: SidebarSection })

/** A column's sections and the one being named, shared by its header's button and its list. */
export function useSections(stored: StoredLayout) {
  const [naming, setNaming] = useState<string | null>(null)
  const layout = stored.layout ?? emptyLayout()
  /** A new section, named at once in its header; `move` may put an item in it. */
  const create = (move?: (added: SidebarLayout, id: string) => SidebarLayout): void => {
    const id = newSectionId()
    const added = addSection(layout, id, NEW_SECTION_NAME)
    stored.save(move ? move(added, id) : added)
    setNaming(id)
  }
  return { ready: stored.layout !== null, layout, save: stored.save, naming, setNaming, create }
}
export type Sections = ReturnType<typeof useSections>

export function NewSectionButton({ sections }: { sections: Sections }) {
  return (
    <button
      type="button"
      className="head-btn"
      data-testid="new-section"
      aria-label="New section"
      data-tip="New section"
      disabled={!sections.ready}
      onClick={() => sections.create()}
    >
      <MenuIcon name="folderPlus" className="glyph" />
    </button>
  )
}

interface Props<R> {
  sections: Sections
  /** Every item's id, hidden ones too (listOrder). */
  ids: readonly string[]
  /** The rows the search and the filter keep. */
  rows: readonly R[]
  /** A search is on: every section with a match is open, and nothing moves. */
  searching: boolean
  /** What the rows are, for the empty section's hint. */
  noun: 'routines' | 'workflows'
  /** The item waits for the user: a collapsed section holding one is marked. */
  waiting: (id: string) => boolean
  /** One row; `more` is its ⋯ button, last in its line. */
  children: (row: R, more: ReactNode) => ReactNode
}

/** The Routines and Workflows columns' rows in the user's sections, arranged as the Agents sidebar's are. */
export function SectionedList<R extends { id: string; name: string }>(p: Props<R>) {
  const { layout, save, naming, setNaming } = p.sections
  const [menu, setMenu] = useState<Menu | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  // Where a dragged row would land; undefined while it is not over a spot.
  const [itemDrop, setItemDrop] = useState<Spot | undefined>(undefined)
  // The section a dragged section would land before (null for last); undefined while not over a spot.
  const [sectionDrop, setSectionDrop] = useState<string | null | undefined>(undefined)
  const dragTimer = useRef<number | undefined>(undefined)
  const menuRef = useRef<HTMLDivElement>(null)
  // Rows drag with a mouse; on a touch screen the ⋯ menu moves them.
  const [canDrag] = useState(() => !coarsePointer())
  const closeMenu = useCallback(() => setMenu(null), [])
  useDismiss(menu !== null, closeMenu, menuRef)
  useFitInViewport(menuRef, menu, menu?.above)
  useEffect(() => () => window.clearTimeout(dragTimer.current), [])

  const view = listSectionsView(layout, p.ids, p.rows, p.searching)
  const movable = p.sections.ready && !p.searching
  const lists = new Map<string, string[]>([
    ['', view.unassigned.map((r) => r.id)],
    ...view.sections.map((s) => [s.section.id, s.rows.map((r) => r.id)] as [string, string[]])
  ])
  const collapsed = new Set(layout.sections.filter((s) => s.collapsed).map((s) => s.id))
  const shownSections = view.sections.map((s) => s.section.id)

  // Drops end the drag themselves: a row that moves on drop is a new element, so its dragend never reaches React.
  const endDrag = (): void => {
    window.clearTimeout(dragTimer.current)
    setDrag(null)
    setItemDrop(undefined)
    setSectionDrop(undefined)
  }
  const dragProps = (d: Drag, enabled = true) => ({
    draggable: canDrag && movable && enabled,
    onDragStart: (e: DragEvent) => {
      e.stopPropagation()
      if (d.item !== null) e.dataTransfer.setData(ITEM_TYPE, d.item)
      else e.dataTransfer.setData(SECTION_TYPE, d.section)
      e.dataTransfer.effectAllowed = 'move'
      // Chromium cancels a drag whose source moves during dragstart, and the drop area a drag opens can move it.
      dragTimer.current = window.setTimeout(() => setDrag(d))
    },
    onDragEnd: endDrag
  })
  const dragOver = (e: DragEvent): void => {
    if (carries(e, SECTION_TYPE)) {
      const spot = sectionSpot(e, shownSections)
      if (spot === undefined) return setSectionDrop(undefined)
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      return setSectionDrop(spot)
    }
    if (!carries(e, ITEM_TYPE)) return
    const spot = itemSpot(e, lists, collapsed)
    if (!spot) return setItemDrop(undefined)
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    if (spot.section !== itemDrop?.section || spot.before !== itemDrop.before) setItemDrop(spot)
  }
  const dropProps = {
    onDragEnter: dragOver,
    onDragOver: dragOver,
    onDragLeave: (e: DragEvent<HTMLDivElement>) => {
      // dragleave also fires when crossing into a child, so only leaving the box counts.
      const r = e.currentTarget.getBoundingClientRect()
      if (e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom) return
      setItemDrop(undefined)
      setSectionDrop(undefined)
    },
    onDrop: (e: DragEvent) => {
      if (carries(e, SECTION_TYPE)) {
        const spot = sectionSpot(e, shownSections)
        if (spot === undefined) return
        e.preventDefault()
        const next = moveSection(layout, e.dataTransfer.getData(SECTION_TYPE), spot)
        if (next !== layout) save(next)
        return endDrag()
      }
      if (!carries(e, ITEM_TYPE)) return
      const spot = itemSpot(e, lists, collapsed)
      if (!spot) return
      e.preventDefault()
      const next = moveItem(layout, p.ids, e.dataTransfer.getData(ITEM_TYPE), spot)
      if (next !== layout) save(next)
      endDrag()
    }
  }

  const commitName = (section: SidebarSection, name: string): void => {
    setNaming(null)
    const next = name.trim().slice(0, SECTION_NAME_MAX)
    if (next !== '' && next !== section.name) save(renameSection(layout, section.id, next))
  }
  /** From the menu: last in a section, or first outside them. */
  const moveTo = (id: string, section: string | null): void => {
    setMenu(null)
    if (sectionOf(layout, id) === section) return
    const before = section === null ? (unassignedOrder(layout, p.ids).find((k) => k !== id) ?? null) : null
    save(moveItem(layout, p.ids, id, { section, before }))
  }

  const moreButton = (
    label: string,
    testId: string,
    open: boolean,
    target: { item: string; name: string } | { section: SidebarSection }
  ) => (
    <button
      type="button"
      className={open ? 'row-action more shown' : 'row-action more'}
      data-testid={testId}
      aria-label={`${label} options`}
      aria-haspopup="menu"
      aria-expanded={open}
      data-tip="Options"
      disabled={!p.sections.ready}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect()
        setMenu(open ? null : { ...target, right: r.right, top: r.bottom + 4, above: r.top - 4 })
      }}
    >
      <Glyph name="more" />
    </button>
  )

  const rowBlock = (row: R, section: string | null) => (
    <div
      key={row.id}
      className={
        'wf-row-group' +
        (drag?.item === row.id ? ' dragging' : '') +
        (itemDrop && itemDrop.section === section && itemDrop.before === row.id ? ' drop-before' : '')
      }
      data-item-key={row.id}
      {...dragProps({ item: row.id, section: null })}
    >
      {p.children(
        row,
        moreButton(row.name, 'list-row-menu-button', menu !== null && 'item' in menu && menu.item === row.id, {
          item: row.id,
          name: row.name
        })
      )}
    </div>
  )

  const itemsList = (rows: R[], section: string | null, empty: string | null) => (
    <div
      className={itemDrop?.section === section && itemDrop.before === null ? 'section-items drop-end' : 'section-items'}
      data-section-id={section ?? ''}
      data-testid={section === null ? 'unassigned-items' : 'section-items'}
    >
      {rows.map((r) => rowBlock(r, section))}
      {rows.length === 0 && empty !== null && <p className="section-empty">{empty}</p>}
    </div>
  )

  const sectionBlock = ({ section, rows }: { section: SidebarSection; rows: R[] }) => {
    const open = p.searching || !section.collapsed
    const isNaming = naming === section.id
    return (
      <div
        key={section.id}
        className={
          'sidebar-section user-section' +
          (drag?.section === section.id ? ' dragging' : '') +
          (sectionDrop === section.id ? ' drop-before' : '')
        }
        data-testid="user-section"
        data-section-block={section.id}
        role="group"
        aria-label={section.name}
      >
        <div
          className={itemDrop?.section === section.id && !open ? 'section-head drop-into' : 'section-head'}
          data-section-head={section.id}
          {...dragProps({ item: null, section: section.id }, !isNaming)}
        >
          {isNaming ? (
            <input
              className="field rename section-rename"
              defaultValue={section.name}
              maxLength={SECTION_NAME_MAX}
              aria-label="Section name"
              data-testid="section-rename"
              autoFocus
              onFocus={(e) => e.target.select()}
              onBlur={(e) => commitName(section, e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) commitName(section, e.currentTarget.value)
                else if (e.key === 'Escape') setNaming(null)
              }}
            />
          ) : (
            <>
              <h3 className="section-label">
                <button
                  type="button"
                  className={open ? 'section-toggle open' : 'section-toggle'}
                  data-testid="section-toggle"
                  aria-expanded={open}
                  disabled={p.searching}
                  onClick={() => save(setSectionCollapsed(layout, section.id, open))}
                >
                  <span className="section-name">{section.name}</span>
                  {!open && section.items.some(p.waiting) && (
                    <span
                      className="approval-badge compact"
                      role="status"
                      aria-label="Approval needed"
                      data-tip="Approval needed"
                      data-testid="section-approval-badge"
                    />
                  )}
                  <Glyph name="chevron" />
                </button>
              </h3>
              {moreButton(section.name, 'section-menu-button', menu !== null && 'section' in menu && menu.section.id === section.id, {
                section
              })}
            </>
          )}
        </div>
        {open && itemsList(rows, section.id, `Drag ${p.noun} here`)}
      </div>
    )
  }

  const showUnassigned = view.unassigned.length > 0 || drag !== null
  const moveMenu = (id: string) => {
    const current = sectionOf(layout, id)
    const dest = (section: string | null, label: string) => (
      <button
        key={section ?? ''}
        type="button"
        role="menuitemradio"
        aria-checked={current === section}
        autoFocus={section === null}
        data-testid="move-to-option"
        onClick={() => moveTo(id, section)}
      >
        <MenuIcon name={section === null ? 'inbox' : 'folder'} />
        <span className="menu-text">{label}</span>
        {current === section && <MenuIcon name="check" className="menu-icon menu-current" />}
      </button>
    )
    return (
      <>
        <div className="menu-label">Move to section</div>
        {dest(null, 'Outside sections')}
        {layout.sections.map((s) => dest(s.id, s.name))}
        <div className="menu-sep" />
        <button
          type="button"
          role="menuitem"
          data-testid="move-to-new-section"
          onClick={() => {
            setMenu(null)
            p.sections.create((added, section) => moveItem(added, p.ids, id, { section, before: null }))
          }}
        >
          <MenuIcon name="folderPlus" />
          New section
        </button>
      </>
    )
  }

  return (
    <>
      <div className={drag?.item ? 'agent-list moving list-sections' : 'list-sections'} {...dropProps}>
        {view.sections.length > 0 && (
          <div className={sectionDrop === null ? 'user-sections drop-end' : 'user-sections'}>{view.sections.map(sectionBlock)}</div>
        )}
        {showUnassigned && (
          <>
            {view.sections.length > 0 && <div className="list-divider" role="separator" />}
            {itemsList(view.unassigned, null, drag?.item && view.unassigned.length === 0 ? 'Drop here for no section' : null)}
          </>
        )}
      </div>
      {menu && (
        <div
          ref={menuRef}
          className="menu"
          role="menu"
          aria-label={'section' in menu ? `${menu.section.name} options` : `${menu.name} options`}
          data-testid={'section' in menu ? 'section-menu' : 'list-row-menu'}
          style={{ left: menu.right, top: menu.top, transform: 'translateX(-100%)' }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {'section' in menu ? (
            <>
              <button
                type="button"
                role="menuitem"
                autoFocus
                data-testid="section-menu-rename"
                onClick={() => {
                  setNaming(menu.section.id)
                  setMenu(null)
                }}
              >
                <MenuIcon name="pencil" />
                Rename
              </button>
              <button
                type="button"
                role="menuitem"
                className="danger"
                data-testid="section-menu-delete"
                data-tip={`Its ${p.noun} move out of it; nothing is deleted`}
                onClick={() => {
                  setMenu(null)
                  save(removeSection(layout, p.ids, menu.section.id))
                }}
              >
                <MenuIcon name="trash" />
                Delete section
              </button>
            </>
          ) : (
            moveMenu(menu.item)
          )}
        </div>
      )}
    </>
  )
}
