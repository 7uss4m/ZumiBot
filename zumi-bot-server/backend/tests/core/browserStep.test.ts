import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { matchTarget } from '@zumibot/shared/browserMatch'
import type { BrowserAction } from '@zumibot/shared/browserRecording'
import type { TemplateCtx } from '@zumibot/shared/workflowTemplate'
import type { BrowserCommand, BrowserOwner, BrowserResult } from '../../src/core/browser/types'
import {
  browserOwnerOf,
  failureText,
  replayBrowserStep,
  type BrowserStep,
  type BrowserStepDeps
} from '../../src/core/workflows/browserStep'

const owner: BrowserOwner = { profileId: 'p1', chatId: 'workflow:run1:visit1', turnId: 'visit1:1' }
const ctx = (text: string | null = 'March'): TemplateCtx => ({ inputs: [], names: {}, outputs: {}, trigger: { text, call: null } })
const ok = (data: unknown = null): BrowserResult => ({ ok: true, data })
const fail = (code: string, message = code): BrowserResult => ({ ok: false, code, message })
const el = (role: string, name: string, frame?: string) => ({ role, name, ...(frame ? { frame } : {}) })
const t = (role: string, name: string, nth = 0) => ({ role, name, nth })

const step = (actions: BrowserAction[], over: Partial<BrowserStep> = {}): BrowserStep =>
  ({ id: 's', handle: 's', name: 'Replay', x: 0, y: 0, kind: 'browser', agent: 'alpha', actions, waitSeconds: 1, ...over }) as BrowserStep

interface Fake {
  deps: BrowserStepDeps
  log: BrowserCommand[]
  sleeps: number[]
  ended: string[]
  /** reserve() and endTurn() calls in the order they came, so a reservation is seen to precede the lease's end. */
  order: string[]
  reserved: { agent: string; key: string; ms: number }[]
  dropped: string[]
  page: { url: string; title: string; text: string; elements: ReturnType<typeof el>[]; tabs: { id: string; title: string; url: string }[] }
  /** Called for every command before the default answer; return a result to take over. */
  hook?: (c: BrowserCommand, refs: Map<string, ReturnType<typeof el>>) => BrowserResult | undefined
  downloads: { name: string; path: string }[]
  grabs: Record<string, string>
  copiedFor: string[]
}

// The wait budget counts each command's real duration (Date.now around it) while sleeps are faked: on a loaded machine a
// command's few milliseconds would shorten the next sleep. A fixed clock keeps the expected sleeps exact; a test that
// needs time to pass sets Date.now itself.
beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
})
afterEach(() => {
  vi.restoreAllMocks()
})

function fake(over: Partial<Fake['page']> = {}): Fake {
  const f: Fake = {
    log: [],
    sleeps: [],
    ended: [],
    order: [],
    reserved: [],
    dropped: [],
    downloads: [],
    grabs: {},
    copiedFor: [],
    page: {
      url: 'https://portal.example.com/login',
      title: 'Login',
      text: 'Welcome',
      elements: [],
      tabs: [{ id: 'tab1', title: 'Login', url: 'https://portal.example.com/login' }],
      ...over
    },
    deps: undefined as never
  }
  const refs = new Map<string, ReturnType<typeof el>>()
  const stamp = { generation: 'g', tabId: 'tab1', observationId: 'o' }
  f.deps = {
    async run(_o, c) {
      f.log.push(c)
      const taken = f.hook?.(c, refs)
      if (taken) return taken
      switch (c.op) {
        case 'tabs':
          // The first tab is the page the fake shows: its url and title follow `page`.
          return ok({
            tabs: f.page.tabs.map((x, i) => (i === 0 ? { ...x, url: f.page.url, title: f.page.title } : x)),
            activeTabId: f.page.tabs[0]!.id
          })
        case 'observe':
          return ok({ stamp, text: f.page.text, elements: [] })
        case 'find': {
          const m = matchTarget(f.page.elements, c.target)
          if ('error' in m) return fail(m.error === 'none' ? 'not_found' : 'ambiguous')
          const ref = `ref-${f.page.elements.indexOf(m.el)}`
          refs.set(ref, m.el)
          return ok({ stamp, ref })
        }
        case 'grab':
          return ok({ text: f.grabs[refs.get(c.ref)!.name] ?? '' })
        case 'navigate':
          f.page.url = c.url
          return ok()
        default:
          return ok()
      }
    },
    profileOf: async () => 'p1',
    itemName: (id) => (id === 'item1' ? 'Portal' : null),
    downloadsSince: async () => f.downloads,
    copyDownloads: async (run, files) => {
      f.copiedFor.push(run)
      return files.map((x) => ({ name: x.name, path: `/data/workflow-files/run1/${x.name}` }))
    },
    sleep: async (ms) => {
      f.sleeps.push(ms)
    },
    endTurn: async (id) => {
      f.ended.push(id)
      f.order.push(`end:${id}`)
    },
    reserve: async (agent, key, ms) => {
      f.reserved.push({ agent, key, ms })
      f.order.push(`reserve:${key}`)
    },
    dropReservation: (key) => {
      f.dropped.push(key)
    },
    handOver: () => undefined,
    scrub: (s) => s.split('hunter2').join('[hidden by vault]')
  }
  return f
}
const run = (f: Fake, s: BrowserStep, c = ctx(), signal = new AbortController().signal) => replayBrowserStep(f.deps, s, c, owner, signal)
const outputOf = (r: { output: string }) => JSON.parse(r.output) as Record<string, unknown>

describe('replayBrowserStep', () => {
  it('replays the actions in order and answers {url, title, text, grabbed, downloads}', async () => {
    const f = fake({ elements: [el('textbox', 'Search'), el('button', 'Go'), el('link', 'Total')], text: 'Invoices page' })
    f.grabs['Total'] = '€1 240.00'
    f.downloads = [{ name: 'invoice.pdf', path: '/tmp/x/invoice.pdf' }]
    const r = await run(
      f,
      step([
        { op: 'open', url: 'https://portal.example.com/invoices' },
        { op: 'type', target: t('textbox', 'Search'), text: 'March' },
        { op: 'click', target: t('button', 'Go') },
        { op: 'grab', target: t('link', 'Total'), name: 'total' }
      ])
    )
    expect(r.ok).toBe(true)
    expect(outputOf(r)).toEqual({
      url: 'https://portal.example.com/invoices',
      title: 'Login',
      text: 'Invoices page',
      grabbed: { total: '€1 240.00' },
      downloads: [{ name: 'invoice.pdf', path: '/data/workflow-files/run1/invoice.pdf' }]
    })
    const ops = f.log.map((c) => c.op).filter((op) => op !== 'tabs')
    expect(ops).toEqual(['navigate', 'find', 'type', 'find', 'click', 'find', 'grab', 'settle', 'observe'])
    expect(f.log.find((c) => c.op === 'type')).toMatchObject({ op: 'type', text: 'March', ref: 'ref-0' })
    expect(f.ended).toEqual(['visit1:1']) // the lease ends with the step
  })

  it('acts on the match at nth among equals, and on a lone match whatever nth says', async () => {
    const f = fake({ elements: [el('button', 'Delete'), el('button', 'delete'), el('button', 'Delete'), el('button', 'Save')] })
    await run(
      f,
      step([
        { op: 'click', target: t('button', 'Delete', 1) },
        { op: 'click', target: t('button', 'Save', 4) }
      ])
    )
    const clicks = f.log.filter((c) => c.op === 'click') as Extract<BrowserCommand, { op: 'click' }>[]
    expect(clicks.map((c) => c.ref)).toEqual(['ref-1', 'ref-3'])
  })

  it('never takes the first of several when nth is past them: it waits, then fails', async () => {
    const f = fake({ elements: [el('button', 'Delete'), el('button', 'Delete')] })
    const r = await run(f, step([{ op: 'click', target: t('button', 'Delete', 5) }]))
    expect(r.ok).toBe(false)
    expect(f.log.some((c) => c.op === 'click')).toBe(false)
  })

  it('fails a missing element with the spec text, the steps done and not reached, and the page as far as it got', async () => {
    const f = fake({ elements: [el('textbox', 'Search invoices')], text: 'Sign-in page' })
    const r = await run(
      f,
      step([
        { op: 'open', url: 'https://portal.example.com/login' },
        { op: 'click', target: t('button', 'Sign in') },
        { op: 'type', target: t('textbox', 'Search invoices'), text: 'March' }
      ])
    )
    expect(r).toMatchObject({ ok: false })
    if (r.ok) return
    expect(r.error).toBe(
      [
        `Step 2 of 3: couldn't find button "Sign in" within 1 s. Page: portal.example.com/login`,
        'Steps:',
        '1. ✓ Open https://portal.example.com/login',
        '2. ✗ Click button "Sign in"',
        '3. – Type "March" in textbox "Search invoices"'
      ].join('\n')
    )
    expect(outputOf(r)).toMatchObject({ url: 'https://portal.example.com/login', title: 'Login', text: 'Sign-in page' })
    // Polled every 500 ms for the 1 s budget, and the type was never tried.
    expect(f.sleeps).toEqual([500, 500])
    expect(f.log.some((c) => c.op === 'type')).toBe(false)
    expect(f.ended).toEqual(['visit1:1'])
  })

  it('finds an element that appears while it waits', async () => {
    const f = fake()
    let finds = 0
    f.hook = (c) => {
      if (c.op === 'find' && ++finds === 3) f.page.elements.push(el('button', 'Sign in'))
      return undefined
    }
    const r = await run(f, step([{ op: 'click', target: t('button', 'Sign in') }], { waitSeconds: 5 }))
    expect(r.ok).toBe(true)
    expect(f.sleeps.filter((ms) => ms === 500)).toEqual([500, 500])
  })

  it('fills {{trigger.text}} raw into a typed value marked ask-each-run, but leaves a literal alone', async () => {
    const f = fake({ elements: [el('textbox', 'Month'), el('textbox', 'Note')] })
    await run(
      f,
      step([
        { op: 'type', target: t('textbox', 'Month'), text: 'for {{trigger.text}}', ask: 'Month' },
        { op: 'type', target: t('textbox', 'Note'), text: 'keep {{trigger.text}} as typed' }
      ])
    )
    const typed = f.log.filter((c) => c.op === 'type') as Extract<BrowserCommand, { op: 'type' }>[]
    expect(typed.map((c) => c.text)).toEqual(['for March', 'keep {{trigger.text}} as typed'])
  })

  it('fills an asked open URL in its path and query only, percent-encoded, host literal', async () => {
    const f = fake()
    const r = await run(
      f,
      step([{ op: 'open', url: 'https://portal.example.com/invoices?month={{trigger.text}}', ask: 'Month' }]),
      ctx('a b&c')
    )
    expect(r.ok).toBe(true)
    expect(f.log.find((c) => c.op === 'navigate')).toEqual({ op: 'navigate', url: 'https://portal.example.com/invoices?month=a%20b%26c' })
    const hostFilled = await run(fake(), step([{ op: 'open', url: 'https://{{trigger.text}}.example.com/', ask: 'Host' }]), ctx('evil'))
    expect(hostFilled.ok).toBe(false)
  })

  it('refuses an open URL that is not http or https, filled or not', async () => {
    for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'about:blank', 'ftp://x.test/']) {
      const f = fake()
      const r = await run(f, step([{ op: 'open', url }]))
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.error).toContain('http')
      expect(f.log.some((c) => c.op === 'navigate')).toBe(false)
    }
  })

  it('fills from the vault by item id and field, and the failure text names the item, never a value', async () => {
    const f = fake({ elements: [el('textbox', 'Username'), el('textbox', 'Password'), el('button', 'Sign in')] })
    const actions: BrowserAction[] = [
      { op: 'fill', target: t('textbox', 'Username'), item: 'item1', field: 'username' },
      { op: 'fill', target: t('textbox', 'Password'), item: 'item1', field: 'password' },
      { op: 'click', target: t('button', 'Sign in') }
    ]
    expect((await run(f, step(actions))).ok).toBe(true)
    const fills = f.log.filter((c) => c.op === 'fillVault')
    expect(fills).toMatchObject([
      { op: 'fillVault', item: 'item1', field: 'username' },
      { op: 'fillVault', item: 'item1', field: 'password' }
    ])
    // The browser refuses the second fill, with a message that holds no value.
    const g = fake({ elements: [el('textbox', 'Username'), el('textbox', 'Password')] })
    g.hook = (c) =>
      c.op === 'fillVault' && c.field === 'password' ? fail('wrong_site', 'This login is saved for other.example.com') : undefined
    const r = await run(g, step(actions))
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('2. ✗ Password ← vault item "Portal" (password)')
    expect(r.error).toContain('1. ✓ Username ← vault item "Portal" (username)')
    expect(r.error).toContain('This login is saved for other.example.com')
  })

  it('says a card is not approved when no approval card could be shown', async () => {
    const f = fake({ elements: [el('textbox', 'Card number')] })
    f.hook = (c) => (c.op === 'fillVault' ? fail('approval_unavailable', 'No approval card could be shown for this turn.') : undefined)
    const r = await run(f, step([{ op: 'fill', target: t('textbox', 'Card number'), item: 'item1', field: 'number' }]))
    expect(r).toMatchObject({ ok: false })
    if (!r.ok) expect(r.error.split('\n')[0]).toBe('Step 1 of 1: Card not approved for portal.example.com. Page: portal.example.com/login')
  })

  it('stops at once when aborted during the wait: "Stopped", the lease ended, nothing more asked of the browser', async () => {
    const f = fake()
    const ac = new AbortController()
    f.deps.sleep = async (ms) => {
      f.sleeps.push(ms)
      ac.abort()
    }
    const r = await run(f, step([{ op: 'click', target: t('button', 'Never') }], { waitSeconds: 30 }), ctx(), ac.signal)
    expect(r).toMatchObject({ ok: false, error: 'Stopped' })
    expect(f.sleeps).toEqual([500])
    expect(f.ended).toEqual(['visit1:1'])
    const after = f.log.length
    expect(f.log.filter((c) => c.op === 'find')).toHaveLength(1)
    expect(after).toBeLessThan(5)
  })

  it('reserves the agent browser for 2 minutes under the visit id before the lease ends, when it finishes', async () => {
    const f = fake({ elements: [el('button', 'Go')] })
    const r = await run(f, step([{ op: 'click', target: t('button', 'Go') }]))
    expect(r.ok).toBe(true)
    expect(f.reserved).toEqual([{ agent: 'alpha', key: 'visit1', ms: 120_000 }])
    expect(f.order).toEqual(['reserve:visit1', 'end:visit1:1'])
  })

  it('reserves it after a failure too, so a rescue agent finds the page as the replay left it', async () => {
    const f = fake()
    const r = await run(f, step([{ op: 'click', target: t('button', 'Missing') }]))
    expect(r.ok).toBe(false)
    expect(f.order).toEqual(['reserve:visit1', 'end:visit1:1'])
  })

  it('never reserves after a Stop, and still ends the lease', async () => {
    const f = fake()
    const ac = new AbortController()
    f.deps.sleep = async () => ac.abort()
    const r = await run(f, step([{ op: 'click', target: t('button', 'Never') }], { waitSeconds: 30 }), ctx(), ac.signal)
    expect(r).toMatchObject({ ok: false, error: 'Stopped' })
    expect(f.reserved).toEqual([])
    expect(f.order).toEqual(['end:visit1:1'])
  })

  it('a Stop that lands while the reservation is being made undoes it', async () => {
    const f = fake()
    const ac = new AbortController()
    f.deps.reserve = async (_a, key) => {
      f.order.push(`reserve:${key}`)
      ac.abort()
    }
    const r = await run(f, step([{ op: 'reload' }]), ctx(), ac.signal)
    expect(r.ok).toBe(true)
    expect(f.dropped).toEqual(['visit1'])
  })

  it('a reservation that cannot be made leaves the result and the lease end as they were', async () => {
    const f = fake()
    f.deps.reserve = async () => {
      throw new Error('profile store down')
    }
    const r = await run(f, step([{ op: 'reload' }]))
    expect(r.ok).toBe(true)
    expect(f.ended).toEqual(['visit1:1'])
  })

  it('caps the output text at 20 000 characters', async () => {
    const f = fake({ text: 'x'.repeat(32_000) })
    const r = await run(f, step([{ op: 'reload' }]))
    expect(r.ok).toBe(true)
    expect((outputOf(r).text as string).length).toBe(20_000)
  })

  it('scrubs the page text, title, grabbed text and failure text', async () => {
    const f = fake({ elements: [el('link', 'Echo')], text: 'Typed hunter2', title: 'hunter2 page' })
    f.grabs['Echo'] = 'my hunter2'
    const r = await run(f, step([{ op: 'grab', target: t('link', 'Echo'), name: 'echo' }]))
    expect(r.ok).toBe(true)
    expect(r.output).not.toContain('hunter2')
    expect(outputOf(r)).toMatchObject({
      title: '[hidden by vault] page',
      text: 'Typed [hidden by vault]',
      grabbed: { echo: 'my [hidden by vault]' }
    })
    const g = fake({ text: 'hunter2' })
    g.hook = (c) => (c.op === 'reload' ? fail('command_failed', 'broke at hunter2') : undefined)
    const bad = await run(g, step([{ op: 'reload' }]))
    expect(bad.ok).toBe(false)
    if (!bad.ok) {
      expect(bad.error).not.toContain('hunter2')
      expect(bad.output).not.toContain('hunter2')
    }
  })

  it('fails the step when the page opens a dialog no action answers, and lets a dialog action answer it', async () => {
    const f = fake({ elements: [el('button', 'Remove')] })
    f.hook = (c) => (c.op === 'click' ? ok({ dialogPending: true }) : undefined)
    const bad = await run(f, step([{ op: 'click', target: t('button', 'Remove') }, { op: 'reload' }]))
    expect(bad).toMatchObject({ ok: false })
    if (!bad.ok) expect(bad.error.split('\n')[0]).toBe('Step 1 of 2: The page opened a dialog. Page: portal.example.com/login')
    const g = fake({ elements: [el('button', 'Remove')] })
    g.hook = (c) => (c.op === 'click' ? ok({ dialogPending: true }) : undefined)
    const good = await run(
      g,
      step([
        { op: 'click', target: t('button', 'Remove') },
        { op: 'dialog', accept: true }
      ])
    )
    expect(good.ok).toBe(true)
    expect(g.log.find((c) => c.op === 'dialog')).toEqual({ op: 'dialog', accept: true })
  })

  it('waits for a dialog to open, and fails when none does', async () => {
    const f = fake()
    const r = await run(f, step([{ op: 'dialog', accept: false }]))
    f.hook = undefined
    expect(r.ok).toBe(true) // the fake answers every dialog command
    const g = fake()
    g.hook = (c) => (c.op === 'dialog' ? fail('no_dialog', 'No browser dialog is pending') : undefined)
    const bad = await run(g, step([{ op: 'dialog', accept: true }]))
    expect(bad).toMatchObject({ ok: false })
    if (!bad.ok) expect(bad.error.split('\n')[0]).toContain('no dialog')
  })

  it('counts tabs open at the start, then those it opened, in opening order', async () => {
    const f = fake({ elements: [el('link', 'Report')] })
    let opened = false
    f.hook = (c) => {
      if (c.op === 'click' && !opened) {
        opened = true
        f.page.tabs = [...f.page.tabs, { id: 'tab2', title: 'Report', url: 'https://portal.example.com/report' }]
      }
      return undefined
    }
    const r = await run(
      f,
      step([
        { op: 'click', target: t('link', 'Report') },
        { op: 'tab', index: 1 },
        { op: 'tab', index: 0 }
      ])
    )
    expect(r.ok).toBe(true)
    const selects = f.log.filter((c) => c.op === 'selectTab')
    expect(selects).toEqual([
      { op: 'selectTab', tabId: 'tab2' },
      { op: 'selectTab', tabId: 'tab1' }
    ])
    const missing = await run(fake(), step([{ op: 'tab', index: 3 }]))
    expect(missing.ok).toBe(false)
  })
})

describe('replayBrowserStep: the end of the step and what the browser answers', () => {
  it('lets the page settle after the last action before reading it', async () => {
    const f = fake({ elements: [el('button', 'Go')] })
    await run(f, step([{ op: 'click', target: t('button', 'Go') }]))
    const ops = f.log.map((c) => c.op)
    expect(ops.slice(ops.lastIndexOf('click'))).toEqual(['click', 'tabs', 'settle', 'tabs', 'observe'])
    expect(f.log.find((c) => c.op === 'settle')).toEqual({ op: 'settle', ms: 1000 })
  })

  it('hands find only what is left of the action budget to wait for the page', async () => {
    const f = fake()
    await run(f, step([{ op: 'click', target: t('button', 'Never') }]))
    const waits = f.log.filter((c) => c.op === 'find').map((c) => (c as Extract<BrowserCommand, { op: 'find' }>).settleMs!)
    expect(waits).toHaveLength(3)
    expect(waits[0]).toBeLessThanOrEqual(1000)
    expect(waits[1]).toBeLessThanOrEqual(500)
    expect(waits[2]!).toBeGreaterThanOrEqual(1)
    expect(waits[2]!).toBeLessThanOrEqual(1)
  })

  it('counts the time a command took against the budget, so a slow page cannot stretch waitSeconds', async () => {
    const f = fake()
    let now = 0
    const real = Date.now
    Date.now = () => now
    try {
      f.hook = (c) => {
        if (c.op === 'find') now += 700 // the worker waited for the page
        return undefined
      }
      const r = await run(f, step([{ op: 'click', target: t('button', 'Never') }]))
      expect(r.ok).toBe(false)
      expect(f.log.filter((c) => c.op === 'find')).toHaveLength(2)
    } finally {
      Date.now = real
    }
  })

  it('looks briefly for a download the last click started, and not after a typed value', async () => {
    const f = fake({ elements: [el('link', 'Export')] })
    let asked = 0
    f.deps.downloadsSince = async () => (++asked >= 3 ? [{ name: 'a.pdf', path: '/tmp/a.pdf' }] : [])
    const r = await run(f, step([{ op: 'click', target: t('link', 'Export') }]))
    expect(r.ok).toBe(true)
    expect(outputOf(r).downloads).toEqual([{ name: 'a.pdf', path: '/data/workflow-files/run1/a.pdf' }])
    expect(f.sleeps).toEqual([250, 250])
    expect(f.copiedFor).toEqual(['run1'])
    const g = fake({ elements: [el('textbox', 'Q')] })
    await run(g, step([{ op: 'type', target: t('textbox', 'Q'), text: 'x' }]))
    expect(g.sleeps).toEqual([])
  })

  it('fails with a fixed sentence, no path, when downloads cannot be kept', async () => {
    for (const broken of ['since', 'copy'] as const) {
      const f = fake({ elements: [el('link', 'Export')] })
      f.downloads = [{ name: 'a.pdf', path: '/secret/place/a.pdf' }]
      if (broken === 'since') f.deps.downloadsSince = async () => Promise.reject(new Error('EACCES /secret/place'))
      else f.deps.copyDownloads = async () => Promise.reject(new Error('ENOSPC /secret/place'))
      const r = await run(f, step([{ op: 'click', target: t('link', 'Export') }]))
      expect(r).toMatchObject({ ok: false, error: 'Downloaded files could not be saved' })
      expect(JSON.stringify(r)).not.toContain('/secret')
      expect(outputOf(r).downloads).toEqual([])
      expect(f.ended).toEqual(['visit1:1'])
    }
  })

  it('treats a find answered by a dialog as the dialog, never acting without an element', async () => {
    const f = fake({ elements: [el('button', 'Go')] })
    f.hook = (c) => (c.op === 'find' ? ok({ dialogPending: true }) : undefined)
    const r = await run(f, step([{ op: 'click', target: t('button', 'Go') }]))
    expect(r).toMatchObject({ ok: false })
    if (!r.ok) expect(r.error.split('\n')[0]).toContain('The page opened a dialog')
    expect(f.log.some((c) => c.op === 'click')).toBe(false)
  })

  it('honours a dialog a navigation raised: only a dialog action may follow', async () => {
    const f = fake()
    f.hook = (c) => (c.op === 'navigate' ? ok({ dialogPending: true }) : undefined)
    const bad = await run(f, step([{ op: 'open', url: 'https://a.test/' }, { op: 'reload' }]))
    expect(bad).toMatchObject({ ok: false })
    if (!bad.ok) expect(bad.error.split('\n')[0]).toContain('The page opened a dialog')
    const g = fake()
    g.hook = (c) => (c.op === 'reload' ? ok({ dialogPending: true }) : undefined)
    const good = await run(g, step([{ op: 'reload' }, { op: 'dialog', accept: true }]))
    expect(good.ok).toBe(true)
  })

  it('gives each visit its own chat key and lease turn, and copies under the run id', async () => {
    const d = { profileOf: async () => 'p1' }
    const a = await browserOwnerOf(d, 'alpha', 'run1', 'v1')
    const b = await browserOwnerOf(d, 'alpha', 'run1', 'v2')
    expect(a).toEqual({ profileId: 'p1', chatId: 'workflow:run1:v1', turnId: 'v1:1' })
    expect(b.chatId).not.toBe(a.chatId)
    const f = fake({ elements: [el('link', 'Export')] })
    f.downloads = [{ name: 'a.pdf', path: '/tmp/a.pdf' }]
    await replayBrowserStep(f.deps, step([{ op: 'click', target: t('link', 'Export') }]), ctx(), a, new AbortController().signal)
    expect(f.copiedFor).toEqual(['run1'])
  })
})

describe('failureText', () => {
  const names = (id: string) => (id === 'item1' ? 'Portal' : null)
  it('lists every action with done, failed or not reached, and names vault items', () => {
    const s = step([
      { op: 'open', url: 'https://a.test/x' },
      { op: 'fill', target: t('textbox', 'Pass'), item: 'item1', field: 'password' },
      { op: 'click', target: t('button', 'Go') }
    ])
    expect(failureText(s, 1, 'boom', 'a.test/x', names)).toBe(
      [
        'Step 2 of 3: boom. Page: a.test/x',
        'Steps:',
        '1. ✓ Open https://a.test/x',
        '2. ✗ Password ← vault item "Portal" (password)',
        '3. – Click button "Go"'
      ].join('\n')
    )
  })
})
