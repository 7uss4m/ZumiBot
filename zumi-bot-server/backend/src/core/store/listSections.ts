import type { SectionList, SidebarLayout } from '@zumibot/shared/sidebarLayout'
import { SidebarStore } from './sidebarStore'

/** The Routines and Workflows columns' sections, one file each. Every change is told through `changed`. */
export class ListSections {
  private readonly stores: Record<SectionList, SidebarStore>

  constructor(
    dataDir: string,
    private readonly changed: (list: SectionList, layout: SidebarLayout) => void
  ) {
    this.stores = {
      routines: new SidebarStore(dataDir, 'routine-sections.json'),
      workflows: new SidebarStore(dataDir, 'workflow-sections.json')
    }
  }

  get(list: SectionList): Promise<SidebarLayout> {
    return this.stores[list].get()
  }

  async save(list: SectionList, layout: SidebarLayout): Promise<SidebarLayout> {
    const saved = await this.stores[list].save(layout)
    this.changed(list, saved)
    return saved
  }

  /** A duplicate goes right after its source. */
  copied(list: SectionList, source: string, copy: string): Promise<void> {
    return this.tell(list, this.stores[list].placeAfter(copy, source))
  }

  /** An edited watch is a new item: it takes the old one's place. */
  replaced(list: SectionList, from: string, to: string): Promise<void> {
    return this.tell(list, this.stores[list].swap(from, to))
  }

  // Only where a row shows: a failed write is logged, and the copy or edit it follows still counts.
  private async tell(list: SectionList, change: Promise<SidebarLayout | null>): Promise<void> {
    try {
      const layout = await change
      if (layout) this.changed(list, layout)
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code
      console.error(`placing in the ${list} sections failed:`, typeof code === 'string' ? code : 'error')
    }
  }
}
