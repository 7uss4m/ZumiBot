import { describe, expect, it } from 'vitest'
import { COVER_INTERFACE, KWIN_COVER_SCRIPT, createCoverParser, isKdeSession } from '../src/main/coverWatch'

const call = (member: string, iface = COVER_INTERFACE) =>
  `method call time=1.2 sender=:1.46 -> destination=${COVER_INTERFACE} serial=9 path=/Island; interface=${iface}; member=${member}\n`

describe('coverWatch', () => {
  it('reads each Covered call and its boolean, across chunk boundaries', () => {
    const got: boolean[] = []
    const parse = createCoverParser((v) => got.push(v))
    parse('signal time=1 sender=org.freedesktop.DBus -> destination=:1.2 member=NameAcquired\n   string ":1.2"\n')
    parse(call('Covered') + '   boolean tr')
    parse('ue\n' + call('Covered') + '   boolean false\n')
    expect(got).toEqual([true, false])
  })

  it('ignores other members and other interfaces', () => {
    const got: boolean[] = []
    const parse = createCoverParser((v) => got.push(v))
    parse(call('Other') + '   boolean true\n')
    parse(call('Covered', 'org.example.X') + '   boolean true\n')
    expect(got).toEqual([])
  })

  it('the script reports to the interface the parser reads, and never counts the island itself', () => {
    expect(KWIN_COVER_SCRIPT).toContain(`callDBus("${COVER_INTERFACE}", "/Island", "${COVER_INTERFACE}", "Covered", v)`)
    expect(KWIN_COVER_SCRIPT).toContain('if (isIsland(a)) return last')
  })

  it('knows a KDE session', () => {
    expect(isKdeSession({ XDG_CURRENT_DESKTOP: 'KDE' })).toBe(true)
    expect(isKdeSession({ KDE_FULL_SESSION: 'true' })).toBe(true)
    expect(isKdeSession({ XDG_CURRENT_DESKTOP: 'GNOME' })).toBe(false)
  })
})
