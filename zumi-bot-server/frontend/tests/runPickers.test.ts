import { describe, expect, it } from 'vitest'
import { effortPicker, modePicker, runMenuLayout, runSummary, voiceEffortOptions } from '../src/state/runPickers'
import { styleFile } from './stylesheet'

const values = (v: { options: { value: string | null }[] } | null) => v?.options.map((o) => o.value)

describe('mode picker', () => {
  it("a Claude chat offers Auto (the server's), Ask permissions, Accept edits and Plan mode", () => {
    const v = modePicker('claude', {})
    expect(values(v)).toEqual([null, 'manual', 'acceptEdits', 'plan'])
    expect(v.options.map((o) => o.label)).toEqual(['Auto', 'Ask permissions', 'Accept edits', 'Plan mode'])
    expect([v.label, v.current]).toEqual(['Auto', null])
  })

  it('gives every Claude mode a plain line under its name, so the Claude Code names need no knowing', () => {
    expect(modePicker('claude', {}).options.map((o) => o.hint)).toEqual([
      'Asks before risky steps',
      'Asks before every edit and command',
      'Edits files freely, asks before commands',
      'Plans first, changes nothing until you approve'
    ])
  })

  it("names the chat's own mode, and says a Plan chat goes back to Auto once its plan is approved", () => {
    const v = modePicker('claude', { permissionMode: 'plan' })
    expect([v.label, v.current]).toEqual(['Plan mode', 'plan'])
    expect(v.title).toMatch(/Approving the plan switches the chat back to Auto/)
    expect(modePicker('claude', { permissionMode: 'acceptEdits' }).label).toBe('Accept edits')
  })

  it("a Codex chat offers Auto, Ask and Plan, and shows a mode it can't run as Auto", () => {
    expect(values(modePicker('codex', {}))).toEqual([null, 'manual', 'plan'])
    expect(modePicker('codex', { permissionMode: 'manual' }).current).toBe('manual')
    expect(modePicker('codex', { permissionMode: 'plan' }).title).toMatch(/nothing until you approve its plan/)
    expect([
      modePicker('codex', { permissionMode: 'acceptEdits' }).label,
      modePicker('codex', { permissionMode: 'acceptEdits' }).current
    ]).toEqual(['Auto', null])
  })

  it("an ACP chat offers Ask permissions only, checked whatever the chat stored, and says the agent's own settings decide which calls ask", () => {
    for (const chat of [{}, { permissionMode: 'manual' as const }, { permissionMode: 'plan' as const }]) {
      const v = modePicker('acp', chat)
      expect(values(v)).toEqual(['manual'])
      expect(v.options.map((o) => o.label)).toEqual(['Ask permissions'])
      expect(v.options[0]?.hint).toBeTruthy()
      expect([v.label, v.current]).toEqual(['Ask permissions', 'manual'])
      expect(v.title).toMatch(/^Ask permissions: .*ask-first mode \(default\) when it has one.*own settings decide which calls ask/)
      // Nothing to change, so no "from the next message".
      expect(v.title).not.toMatch(/next message/)
    }
    expect(runSummary(null, modePicker('acp', {}), effortPicker('acp', {}))).toBe('Ask')
    expect(effortPicker('acp', {})).toBeNull()
    expect(effortPicker('acp', {}, [])).toBeNull()
    const offered = effortPicker('acp', {}, ['high', 'low', 'nope'])
    expect(offered?.options.map((o) => o.value)).toEqual(['low', 'high'])
    expect(effortPicker('acp', { effort: 'high' }, ['low', 'high'])?.current).toBe('high')
    // A stored level the session does not list falls back to the first advertised one.
    expect(effortPicker('acp', { effort: 'max' }, ['low', 'high'])?.current).toBe('low')
  })

  it("a remote agent's chat offers Ask permissions only, and says the remote server decides what runs", () => {
    for (const chat of [{}, { permissionMode: 'manual' as const }, { permissionMode: 'plan' as const }]) {
      const v = modePicker('ag-ui', chat)
      expect(values(v)).toEqual(['manual'])
      expect(v.options[0]?.hint).toBeTruthy()
      expect([v.label, v.current]).toEqual(['Ask permissions', 'manual'])
      expect(v.title).toMatch(/^Ask permissions: the remote server decides what runs\..*card.*interrupt/)
      expect(v.title).not.toMatch(/next message/)
    }
    expect(effortPicker('ag-ui', {})).toBeNull()
  })

  it('an Antigravity chat offers Auto, Ask permissions, Accept edits and Plan mode', () => {
    const v = modePicker('agy', {})
    expect(values(v)).toEqual([null, 'manual', 'acceptEdits', 'plan'])
    expect(v.options.map((o) => o.label)).toEqual(['Auto', 'Ask permissions', 'Accept edits', 'Plan mode'])
    expect([v.label, v.current]).toEqual(['Auto', null])
    expect(v.options.every((o) => (o.hint ?? '').length > 0)).toBe(true)
    // Auto asks before risky steps (ZumiBot judges each request); nothing says Turbo any more.
    expect(v.options[0]?.hint).toBe('Asks before risky steps')
    expect(v.title).toMatch(/destructive or unclear steps get a card/)
    expect(`${v.options[0]?.hint} ${v.title}`).not.toMatch(/turbo|auto-approve/i)

    const acceptEdits = modePicker('agy', { permissionMode: 'acceptEdits' })
    expect([acceptEdits.label, acceptEdits.current]).toEqual(['Accept edits', 'acceptEdits'])
    const plan = modePicker('agy', { permissionMode: 'plan' })
    expect([plan.label, plan.current]).toEqual(['Plan mode', 'plan'])
  })

  it('a Grok chat offers only Ask permissions and Plan mode, and a stored Accept edits reads as Ask permissions', () => {
    const v = modePicker('grok', {})
    expect(values(v)).toEqual(['manual', 'plan'])
    expect([v.label, v.current]).toEqual(['Ask permissions', 'manual'])
    expect(v.options.every((o) => (o.hint ?? '').length > 0)).toBe(true)
    expect(v.title).toMatch(/Grok/)
    const stored = modePicker('grok', { permissionMode: 'acceptEdits' })
    expect([stored.label, stored.current]).toEqual(['Ask permissions', 'manual'])
    expect(modePicker('grok', { permissionMode: 'plan' }).current).toBe('plan')
  })

  it('a Grok chat has no effort picker', () => {
    expect(effortPicker('grok', {})).toBeNull()
  })
})

describe('effort picker', () => {
  it('a Claude chat offers the five levels, lowest first, and Medium when it has none of its own', () => {
    const v = effortPicker('claude', {})
    expect(values(v)).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(v?.options.map((o) => o.label)).toEqual(['Low', 'Medium', 'High', 'Extra high', 'Max'])
    expect(v?.options.every((o) => (o.hint ?? '').length > 0)).toBe(true)
    expect([v?.label, v?.current]).toEqual(['Medium effort', 'medium'])
  })

  it("names the chat's level on the button", () => {
    const v = effortPicker('claude', { effort: 'xhigh' })
    expect([v?.label, v?.current]).toEqual(['Extra high effort', 'xhigh'])
  })

  it('a Codex chat has no effort picker', () => {
    expect(effortPicker('codex', { effort: 'high' })).toBeNull()
  })

  it('an Antigravity chat offers Low, Medium, High and Extra high, defaulting to Medium and falling back from Max', () => {
    const v = effortPicker('agy', {})
    expect(values(v)).toEqual(['low', 'medium', 'high', 'xhigh'])
    expect(v?.options.map((o) => o.label)).toEqual(['Low', 'Medium', 'High', 'Extra high'])
    expect(v?.options.every((o) => (o.hint ?? '').length > 0)).toBe(true)
    expect([v?.label, v?.current]).toEqual(['Medium effort', 'medium'])

    const xhigh = effortPicker('agy', { effort: 'xhigh' })
    expect([xhigh?.label, xhigh?.current]).toEqual(['Extra high effort', 'xhigh'])

    const unsupportedMax = effortPicker('agy', { effort: 'max' })
    expect([unsupportedMax?.label, unsupportedMax?.current]).toEqual(['Medium effort', 'medium'])
  })
})

describe("the phone's one chip for model, mode and effort", () => {
  it("names an agent's default model by the model alone, then the mode, and leaves the default effort out", () => {
    expect(runSummary({ label: 'Default (Opus)' }, modePicker('claude', {}), effortPicker('claude', {}))).toBe('Opus · Auto')
    expect(runSummary({ label: 'Opus' }, modePicker('claude', {}), effortPicker('claude', { effort: 'medium' }))).toBe('Opus · Auto')
  })

  it('shortens the mode to a word and adds the effort level once it is set', () => {
    expect(
      runSummary({ label: 'Sonnet' }, modePicker('claude', { permissionMode: 'plan' }), effortPicker('claude', { effort: 'high' }))
    ).toBe('Sonnet · Plan · High')
    expect(
      runSummary({ label: 'Opus' }, modePicker('claude', { permissionMode: 'acceptEdits' }), effortPicker('claude', { effort: 'xhigh' }))
    ).toBe('Opus · Accept edits · Extra high')
  })

  it('keeps a model moved by a command as the picker names it', () => {
    expect(runSummary({ label: 'Opus · /review' }, modePicker('claude', {}), null)).toBe('Opus · /review · Auto')
  })

  it('a Codex chat has no effort, and a plain Default stays as it reads', () => {
    expect(runSummary({ label: 'Default' }, modePicker('codex', { permissionMode: 'manual' }), effortPicker('codex', {}))).toBe(
      'Default · Ask'
    )
    expect(runSummary(null, null, null)).toBe('')
  })

  it('formats an Antigravity model, mode and effort in one chip', () => {
    expect(
      runSummary({ label: 'gemini-4-neon' }, modePicker('agy', { permissionMode: 'plan' }), effortPicker('agy', { effort: 'high' }))
    ).toBe('gemini-4-neon · Plan · High')
  })
})

describe('runMenuLayout', () => {
  it('stays single-column without search when an engine has one group and one option (ACP, remote)', () => {
    expect(runMenuLayout(false, 1, 1)).toEqual({ wide: false, cols: 1, searchable: false })
  })

  it('uses two wide columns for two-group engines (Codex) and three for three-group engines (Claude, Antigravity)', () => {
    expect(runMenuLayout(false, 2, 3)).toEqual({ wide: true, cols: 2, searchable: true })
    expect(runMenuLayout(false, 3, 13)).toEqual({ wide: true, cols: 3, searchable: true })
  })

  it('stacks on a narrow screen while keeping search whenever there is more than one choice', () => {
    expect(runMenuLayout(true, 3, 13)).toEqual({ wide: false, cols: 1, searchable: true })
    expect(runMenuLayout(true, 1, 1)).toEqual({ wide: false, cols: 1, searchable: false })
    expect(runMenuLayout(false, 1, 4)).toEqual({ wide: false, cols: 1, searchable: true })
  })

  it('styles two-column wide menus without an empty third track', () => {
    const css = styleFile('menus.css')
    expect(css).toMatch(/\.run-menu\.wide\[data-cols=['"]2['"]\]/)
  })
})

describe('voiceEffortOptions', () => {
  it("lists the voice brain engine's levels, and none for engines without effort", () => {
    expect(voiceEffortOptions('claude').map((o) => o.value)).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(voiceEffortOptions('agy').map((o) => o.value)).toEqual(['low', 'medium', 'high', 'xhigh'])
    expect(voiceEffortOptions('codex')).toEqual([])
    expect(voiceEffortOptions('ollama')).toEqual([])
    expect(voiceEffortOptions('claude')[0].label).toBe('Low · Quick answers, the least thinking')
  })
})
