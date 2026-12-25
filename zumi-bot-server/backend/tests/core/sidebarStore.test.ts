import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { SidebarStore } from '../../src/core/store/sidebarStore'

let dir: string
beforeEach(async () => {
  dir = await fs.mkdtemp(join(os.tmpdir(), 'zumibot-sidebar-'))
})
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true })
})

const work = (items: string[]) => ({ id: 's1', name: 'Work', collapsed: true, items })

describe('SidebarStore', () => {
  it('starts empty, and a missing or corrupt file reads as empty', async () => {
    expect(await new SidebarStore(dir).get()).toEqual({ sections: [], unassigned: [], pinned: [] })
    await fs.writeFile(join(dir, 'sidebar.json'), '{oops')
    expect(await new SidebarStore(dir).get()).toEqual({ sections: [], unassigned: [], pinned: [] })
  })

  it('save persists the layout', async () => {
    const l = { sections: [work(['agent:a'])], unassigned: ['group:g'], pinned: ['c1'] }
    await new SidebarStore(dir).save(l)
    expect(await new SidebarStore(dir).get()).toEqual(l)
  })

  it('renameAgent keeps the place under the new name; nothing to rename changes nothing', async () => {
    const s = new SidebarStore(dir)
    await s.save({ sections: [work(['agent:a', 'agent:b'])], unassigned: ['agent:c'], pinned: ['c1'] })
    expect(await s.renameAgent('a', 'z')).toEqual({ sections: [work(['agent:z', 'agent:b'])], unassigned: ['agent:c'], pinned: ['c1'] })
    expect(await s.renameAgent('nobody', 'x')).toBeNull()
    expect((await s.get()).sections[0].items).toEqual(['agent:z', 'agent:b'])
  })

  it('forgetChat drops the group and unpins the chat', async () => {
    const s = new SidebarStore(dir)
    await fs.writeFile(
      join(dir, 'sidebar.json'),
      JSON.stringify({ sections: [work(['group:g1'])], unassigned: ['group:g1x'], pinned: ['g1', 'c2'] })
    )
    expect(await s.get()).toEqual({ sections: [work(['group:g1'])], unassigned: ['group:g1x'], pinned: ['g1', 'c2'] })
    expect(await s.forgetChat('g1')).toEqual({ sections: [work([])], unassigned: ['group:g1x'], pinned: ['c2'] })
    expect(await s.forgetChat('g1')).toBeNull()
    expect(await s.forgetChat('c2')).toEqual({ sections: [work([])], unassigned: ['group:g1x'], pinned: [] })
  })

  it('placeFirst puts a room at the top of its section; a section deleted since changes nothing', async () => {
    const s = new SidebarStore(dir)
    await s.save({ sections: [work(['agent:a'])], unassigned: [], pinned: ['c1'] })
    expect(await s.placeFirst('s1', 'group:g1')).toEqual({ sections: [work(['group:g1', 'agent:a'])], unassigned: [], pinned: ['c1'] })
    expect(await s.placeFirst('s1', 'group:g1')).toBeNull()
    expect(await s.placeFirst('gone', 'group:g2')).toBeNull()
    expect(await s.get()).toEqual({ sections: [work(['group:g1', 'agent:a'])], unassigned: [], pinned: ['c1'] })
  })
})

describe('SidebarStore for a list’s sections', () => {
  it('keeps each file apart, and places copies and swaps in it', async () => {
    const s = new SidebarStore(dir, 'routine-sections.json')
    await s.save({ sections: [work(['r1', 'r2'])], unassigned: [], pinned: [] })
    expect((await new SidebarStore(dir).get()).sections).toEqual([])
    expect((await s.placeAfter('copy', 'r1'))?.sections[0].items).toEqual(['r1', 'copy', 'r2'])
    expect((await s.swap('r2', 'r9'))?.sections[0].items).toEqual(['r1', 'copy', 'r9'])
    expect(await s.swap('gone', 'x')).toBeNull()
  })
})
