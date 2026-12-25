import { describe, expect, it, vi } from 'vitest'
import { NO_FILTER, type BoardFilter } from '../src/state/todoBoard'
import type { RailMode } from '../src/state/railMode'
import {
  applyAgentDeleted,
  applyAppsRouteId,
  applyChatDeleted,
  applyClearInboxFocusNew,
  applyCloseArchived,
  applyCloseMission,
  applyCloseSettings,
  applyDismissNavAndMission,
  applyEditorSaved,
  applyGoToApp,
  applyGoToRoutine,
  applyGoToWorkflow,
  applyInboxFilter,
  applyInboxFocused,
  applyJump,
  applyMissionPage,
  applyMode,
  applyNavOpen,
  applyOpenArchived,
  applyOpenChat,
  applyOpenChatInAgents,
  applyOpenEditor,
  applyOpenHome,
  applyOpenInbox,
  applyOpenInboxMessage,
  applyOpenInboxReminders,
  applyOpenMission,
  applyOpenRoutine,
  applyOpenRunChat,
  applyOpenSettings,
  applyOpenTodoCard,
  applyOpenTodos,
  applyOpenVoice,
  applyPalette,
  applyPendingNav,
  applyPopState,
  applyResolveRouteChat,
  applyResolveRouteChatMissing,
  applyRouteChat,
  applyRouteToChat,
  applyRoutineView,
  applySettings,
  applySwitchMode,
  applyTodosFilter,
  applyTodosPage,
  applyTodosView,
  applyTogglePalette,
  applyView,
  applyVoicePage,
  applyWorkflowsRoute,
  createInitialNavigationState,
  createNavigationStore,
  parseLocation,
  popStateSavedMode,
  type NavigationState
} from '../src/state/navigationStore'

function baseState(pathname = '/', search = '', savedRailMode: RailMode = 'agents'): NavigationState {
  return createInitialNavigationState(parseLocation(pathname, search), savedRailMode)
}

describe('createInitialNavigationState (every route)', () => {
  it('initializes root `/` using savedRailMode and default slices', () => {
    for (const saved of ['agents', 'routines', 'workflows', 'apps'] as const) {
      const s = baseState('/', '', saved)
      expect(s).toEqual({
        view: { kind: 'empty' },
        editorKey: 0,
        pendingNav: null,
        navOpen: false,
        mode: saved,
        routeChat: null,
        routineView: null,
        newRoutineKey: 0,
        workflowsRoute: { workflowId: null, runId: null },
        appsRouteId: null,
        settings: null,
        archive: false,
        todosPage: null,
        todosView: 'kanban',
        todosFilter: NO_FILTER,
        inboxPage: null,
        inboxFilter: 'all',
        inboxOpenFilter: null,
        voicePage: null,
        missionPage: null,
        jump: null,
        shortcutSheet: false,
        palette: false
      })
    }
  })

  it('initializes `/chat/<id>` in agents mode regardless of savedRailMode', () => {
    const s = baseState('/chat/chat%201', '', 'routines')
    expect(s.mode).toBe('agents')
    expect(s.routeChat).toBe('chat 1')
    expect(s.archive).toBe(false)
    expect(s.view).toEqual({ kind: 'empty' })
  })

  it('initializes `/archived` and `/archived/<id>` keeping savedRailMode', () => {
    const list = baseState('/archived', '', 'workflows')
    expect(list.archive).toBe(true)
    expect(list.routeChat).toBeNull()
    expect(list.mode).toBe('workflows')

    const item = baseState('/archived/c-arch', '', 'routines')
    expect(item.archive).toBe(true)
    expect(item.routeChat).toBe('c-arch')
    expect(item.mode).toBe('routines')
  })

  it('initializes `/settings`, `/settings/<section>`, and unknown sections', () => {
    expect(baseState('/settings', '', 'apps').settings).toEqual({ section: 'general', usageChat: null })
    expect(baseState('/settings/usage', '', 'apps').settings).toEqual({ section: 'usage', usageChat: null })
    expect(baseState('/settings/unknown-old', '', 'apps').settings).toEqual({ section: 'general', usageChat: null })
    expect(baseState('/settings/vault', '', 'routines').mode).toBe('routines')
  })

  it('initializes `/todos`, `/todos/<task>`, and legacy `/todos/mine`', () => {
    expect(baseState('/todos', '', 'workflows').todosPage).toEqual({ taskId: null })
    expect(baseState('/todos/t-42', '', 'workflows').todosPage).toEqual({ taskId: 't-42' })
    expect(baseState('/todos/mine', '', 'workflows').todosPage).toEqual({ taskId: null })
    expect(baseState('/todos/t-42', '', 'workflows').mode).toBe('workflows')
  })

  it('initializes `/inbox` and `/inbox/<msg>`', () => {
    expect(baseState('/inbox', '', 'apps').inboxPage).toEqual({ messageId: null })
    expect(baseState('/inbox/m-7', '', 'apps').inboxPage).toEqual({ messageId: 'm-7' })
    expect(baseState('/inbox/m-7', '', 'apps').mode).toBe('apps')
  })

  it('initializes `/voice` and `/voice?start=1`', () => {
    expect(baseState('/voice').voicePage).toEqual({ start: false })
    expect(baseState('/voice', '?start=1').voicePage).toEqual({ start: true })
    expect(baseState('/voice', '?start=0').voicePage).toEqual({ start: false })
  })

  it('initializes `/routines`, `/routines/new`, and `/routines/<id>` in routines mode', () => {
    const list = baseState('/routines', '', 'agents')
    expect(list.mode).toBe('routines')
    expect(list.routineView).toBeNull()

    const fresh = baseState('/routines/new', '', 'agents')
    expect(fresh.mode).toBe('routines')
    expect(fresh.routineView).toEqual({ id: null })

    const saved = baseState('/routines/r-1', '', 'agents')
    expect(saved.mode).toBe('routines')
    expect(saved.routineView).toEqual({ id: 'r-1' })
  })

  it('initializes `/workflows`, `/workflows/<id>`, runs, and audit tab in workflows mode', () => {
    const list = baseState('/workflows', '', 'agents')
    expect(list.mode).toBe('workflows')
    expect(list.workflowsRoute).toEqual({ workflowId: null, runId: null })

    const wf = baseState('/workflows/w-1', '', 'agents')
    expect(wf.mode).toBe('workflows')
    expect(wf.workflowsRoute).toEqual({ workflowId: 'w-1', runId: null })

    const run = baseState('/workflows/w-1/runs/run-2', '', 'agents')
    expect(run.mode).toBe('workflows')
    expect(run.workflowsRoute).toEqual({ workflowId: 'w-1', runId: 'run-2' })

    const audit = baseState('/workflows/w-1/runs/run-2/audit', '', 'agents')
    expect(audit.mode).toBe('workflows')
    expect(audit.workflowsRoute).toEqual({ workflowId: 'w-1', runId: 'run-2', audit: true })
  })

  it('initializes `/apps` and `/apps/<id>` in apps mode', () => {
    const list = baseState('/apps', '', 'agents')
    expect(list.mode).toBe('apps')
    expect(list.appsRouteId).toBeNull()

    const app = baseState('/apps/app-1', '', 'agents')
    expect(app.mode).toBe('apps')
    expect(app.appsRouteId).toBe('app-1')
  })

  it('initializes `/mission` and `/mission/popout`', () => {
    const page = baseState('/mission', '', 'routines')
    expect(page.missionPage).toEqual({ popout: false })
    expect(page.mode).toBe('routines')

    const popout = baseState('/mission/popout', '', 'routines')
    expect(popout.missionPage).toEqual({ popout: true })
    expect(popout.mode).toBe('routines')
  })
})

describe('pure navigation transitions', () => {
  it('openSettings and closeSettings write exact slices and keep identity when unchanged', () => {
    const s0 = baseState('/chat/c1')
    const s1 = applyOpenSettings(s0, 'usage', 'c1', true)
    expect(s1.settings).toEqual({ section: 'usage', usageChat: 'c1' })
    expect(s1.navOpen).toBe(true)
    expect(s1.routeChat).toBe('c1') // underlying view untouched
    expect(applyOpenSettings(s1, 'usage', 'c1', true)).toBe(s1)

    const s2 = applyCloseSettings(s1)
    expect(s2.settings).toBeNull()
    expect(s2.navOpen).toBe(false)
    expect(applyCloseSettings(s2)).toBe(s2)
  })

  it('openArchived and closeArchived write exact slices and preserve open chat on close', () => {
    const s0: NavigationState = {
      ...baseState('/', '', 'workflows'),
      settings: { section: 'general', usageChat: null },
      todosPage: { taskId: 't1' },
      inboxPage: { messageId: 'm1' },
      view: { kind: 'chat', chatId: 'c1' },
      navOpen: false
    }
    const s1 = applyOpenArchived(s0, true)
    expect(s1.settings).toBeNull()
    expect(s1.todosPage).toBeNull()
    expect(s1.inboxPage).toBeNull()
    expect(s1.archive).toBe(true)
    expect(s1.view).toEqual({ kind: 'empty' })
    expect(s1.navOpen).toBe(true)
    expect(s1.mode).toBe('workflows') // mode left untouched
    expect(applyOpenArchived(s1, true)).toBe(s1)

    const withChat = applyView(s1, { kind: 'chat', chatId: 'arch-1' })
    const s2 = applyCloseArchived(withChat)
    expect(s2.archive).toBe(false)
    expect(s2.navOpen).toBe(false)
    expect(s2.view).toEqual({ kind: 'chat', chatId: 'arch-1' }) // archived chat stays open
    expect(applyCloseArchived(s2)).toBe(s2)
  })

  it('openTodos and openTodoCard preserve open card on reopen and clear sibling overlays', () => {
    const s0: NavigationState = {
      ...baseState(),
      settings: { section: 'general', usageChat: null },
      archive: true,
      inboxPage: { messageId: 'm1' },
      view: { kind: 'chat', chatId: 'c1' },
      navOpen: true
    }
    const s1 = applyOpenTodos(s0)
    expect(s1.settings).toBeNull()
    expect(s1.archive).toBe(false)
    expect(s1.inboxPage).toBeNull()
    expect(s1.todosPage).toEqual({ taskId: null })
    expect(s1.view).toEqual({ kind: 'empty' })
    expect(s1.navOpen).toBe(false)
    expect(applyOpenTodos(s1)).toBe(s1)

    const s2 = applyOpenTodoCard(s1, 'task-9')
    expect(s2.todosPage).toEqual({ taskId: 'task-9' })
    expect(applyOpenTodoCard(s2, 'task-9')).toBe(s2)

    // Opening Settings over To-dos and coming back keeps the open card.
    const inSettings = applyOpenSettings(s2, 'about', null, false)
    const backToTodos = applyOpenTodos(inSettings)
    expect(backToTodos.settings).toBeNull()
    expect(backToTodos.todosPage).toBe(s2.todosPage)
  })

  it('openInbox, openInboxReminders, openInboxMessage, clearInboxFocusNew, and inboxFocused', () => {
    const s0: NavigationState = {
      ...baseState(),
      settings: { section: 'general', usageChat: null },
      archive: true,
      todosPage: { taskId: 't1' },
      inboxFilter: 'waiting',
      view: { kind: 'chat', chatId: 'c1' },
      navOpen: true
    }
    // Opening Inbox from closed resets filter to 'all'.
    const s1 = applyOpenInbox(s0)
    expect(s1.settings).toBeNull()
    expect(s1.archive).toBe(false)
    expect(s1.todosPage).toBeNull()
    expect(s1.inboxFilter).toBe('all')
    expect(s1.inboxPage).toEqual({ messageId: null })
    expect(s1.view).toEqual({ kind: 'empty' })
    expect(s1.navOpen).toBe(false)
    expect(applyOpenInbox(s1)).toBe(s1)

    // Already open on a chip: reopening from Settings keeps the chip and existing inboxPage.
    const onCoach = applyInboxFilter(s1, 'coach')
    const inSettings = applyOpenSettings(onCoach, 'general')
    const reopened = applyOpenInbox(inSettings)
    expect(reopened.inboxFilter).toBe('coach')
    expect(reopened.inboxPage).toBe(onCoach.inboxPage)

    // openInboxReminders increments n every time and sets focusNew only when requested.
    const rem1 = applyOpenInboxReminders(reopened, false)
    expect(rem1.inboxFilter).toBe('reminders')
    expect(rem1.inboxOpenFilter).toEqual({ filter: 'reminders', n: 1 })
    expect('focusNew' in rem1.inboxOpenFilter!).toBe(false)

    const rem2 = applyOpenInboxReminders(rem1, true)
    expect(rem2.inboxOpenFilter).toEqual({ filter: 'reminders', n: 2, focusNew: true })

    const cleared = applyClearInboxFocusNew(rem2)
    expect(cleared.inboxOpenFilter).toEqual({ filter: 'reminders', n: 2 })
    expect('focusNew' in cleared.inboxOpenFilter!).toBe(false)
    expect(applyClearInboxFocusNew(cleared)).toBe(cleared)
    expect(applyClearInboxFocusNew(s0)).toBe(s0)

    // openInboxMessage resets filter to 'all' when naming a messageId.
    const msg = applyOpenInboxMessage(cleared, 'm-99')
    expect(msg.inboxFilter).toBe('all')
    expect(msg.inboxPage).toEqual({ messageId: 'm-99' })
    expect(msg.view).toEqual({ kind: 'empty' })
    // A fresh inboxPage each time, so the Inbox's [inboxPage] effect reloads Coach entries again.
    const again = applyOpenInboxMessage(msg, 'm-99')
    expect(again.inboxPage).toEqual(msg.inboxPage)
    expect(again.inboxPage).not.toBe(msg.inboxPage)

    // inboxFocused drops messageId to null once lit, and is a no-op thereafter.
    const lit = applyInboxFocused(msg)
    expect(lit.inboxPage).toEqual({ messageId: null })
    expect(applyInboxFocused(lit)).toBe(lit)
    expect(applyInboxFocused(s0)).toBe(s0)
  })

  it('openMission, closeMission, openVoice, closeNav, dismissNavAndMission, and palette toggle', () => {
    const s0 = applyNavOpen(baseState(), true)
    const m1 = applyOpenMission(s0)
    expect(m1.navOpen).toBe(false)
    expect(m1.missionPage).toEqual({ popout: false })
    expect(applyOpenMission(m1)).toBe(m1)

    // Keeps existing missionPage (e.g. popout: true).
    const pop = baseState('/mission/popout')
    expect(applyOpenMission(pop)).toBe(pop)

    const m2 = applyCloseMission(m1)
    expect(m2.missionPage).toBeNull()
    expect(applyCloseMission(m2)).toBe(m2)

    const v1 = applyOpenVoice(applyNavOpen(m2, true))
    expect(v1.navOpen).toBe(false)
    expect(v1.voicePage).toEqual({ start: true })
    expect(applyOpenVoice(v1)).toBe(v1)
    expect(applyVoicePage(v1, null).voicePage).toBeNull()

    const dis = applyDismissNavAndMission({ ...m1, navOpen: true })
    expect(dis.navOpen).toBe(false)
    expect(dis.missionPage).toBeNull()
    expect(applyDismissNavAndMission(dis)).toBe(dis)

    const p1 = applyTogglePalette(dis)
    expect(p1.palette).toBe(true)
    const p2 = applyTogglePalette(p1)
    expect(p2.palette).toBe(false)
    expect(applyPalette(p2, false)).toBe(p2)
  })

  it('switchMode, openHome, goToRoutine, goToWorkflow, goToApp, and openRoutine', () => {
    const overlaid: NavigationState = {
      ...baseState(),
      settings: { section: 'about', usageChat: null },
      archive: true,
      todosPage: { taskId: 't1' },
      inboxPage: { messageId: 'm1' },
      navOpen: true,
      view: { kind: 'chat', chatId: 'c1' }
    }
    const r = applySwitchMode(overlaid, 'routines')
    expect(r.settings).toBeNull()
    expect(r.archive).toBe(false)
    expect(r.todosPage).toBeNull()
    expect(r.inboxPage).toBeNull()
    expect(r.mode).toBe('routines')
    expect(r.navOpen).toBe(true) // switchMode keeps drawer state
    expect(applySwitchMode(r, 'routines')).toBe(r)

    const home = applyOpenHome(overlaid)
    expect(home.mode).toBe('agents')
    expect(home.view).toEqual({ kind: 'empty' })
    expect(home.navOpen).toBe(false)
    expect(home.settings).toBeNull()
    expect(applyOpenHome(home)).toBe(home)

    const rot = applyOpenRoutine(r, 'r1')
    expect(rot.routineView).toEqual({ id: 'r1' })
    expect(rot.newRoutineKey).toBe(0)
    expect(applyOpenRoutine(rot, 'r1')).toBe(rot)

    // New routine always bumps newRoutineKey.
    const fresh1 = applyOpenRoutine(rot, null)
    expect(fresh1.routineView).toEqual({ id: null })
    expect(fresh1.newRoutineKey).toBe(1)
    const fresh2 = applyOpenRoutine(fresh1, null)
    expect(fresh2.newRoutineKey).toBe(2)

    const goRot = applyGoToRoutine(overlaid, null)
    expect(goRot.mode).toBe('routines')
    expect(goRot.routineView).toEqual({ id: null })
    expect(goRot.newRoutineKey).toBe(1)
    expect(goRot.settings).toBeNull()

    const goWf = applyGoToWorkflow(overlaid, { workflowId: 'w1', runId: 'run1' })
    expect(goWf.mode).toBe('workflows')
    expect(goWf.workflowsRoute).toEqual({ workflowId: 'w1', runId: 'run1' })
    expect(applyGoToWorkflow(goWf, { workflowId: 'w1', runId: 'run1' })).toBe(goWf)

    const goApp = applyGoToApp(overlaid, 'app-1')
    expect(goApp.mode).toBe('apps')
    expect(goApp.appsRouteId).toBe('app-1')
    expect(applyGoToApp(goApp, 'app-1')).toBe(goApp)
  })

  it('openEditor, editorSaved, agentDeleted, chatDeleted, openChat, openChatInAgents, openRunChat, routeChat helpers', () => {
    const onTodos = applyOpenTodos({ ...baseState(), mode: 'routines' })
    const ed1 = applyOpenEditor(onTodos, '/a/bot.md', false)
    expect(ed1.mode).toBe('agents')
    expect(ed1.todosPage).toBeNull()
    expect(ed1.inboxPage).toBeNull()
    expect(ed1.editorKey).toBe(1)
    expect(ed1.view).toEqual({ kind: 'editor', filePath: '/a/bot.md' })
    expect('focusMemory' in ed1.view).toBe(false)

    // Repeat openEditor always bumps editorKey and passes focusMemory when true.
    const ed2 = applyOpenEditor(ed1, '/a/bot.md', true)
    expect(ed2.editorKey).toBe(2)
    expect(ed2.view).toEqual({ kind: 'editor', filePath: '/a/bot.md', focusMemory: true })

    // editorSaved renames filePath without bumping editorKey and drops focusMemory.
    const renamed = applyEditorSaved(ed2, '/a/bot-new.md')
    expect(renamed.editorKey).toBe(2)
    expect(renamed.view).toEqual({ kind: 'editor', filePath: '/a/bot-new.md' })
    expect(applyEditorSaved(renamed, '/a/bot-new.md')).toBe(renamed)

    // agentDeleted leaves editor only if matching filePath.
    expect(applyAgentDeleted(renamed, '/a/other.md')).toBe(renamed)
    const afterDelAgent = applyAgentDeleted(renamed, '/a/bot-new.md')
    expect(afterDelAgent.view).toEqual({ kind: 'empty' })

    // openChat leaves To-dos/Inbox for agents mode; outside them, keeps current mode.
    const chatFromTodos = applyOpenChat(onTodos, 'c1')
    expect(chatFromTodos.mode).toBe('agents')
    expect(chatFromTodos.todosPage).toBeNull()
    expect(chatFromTodos.view).toEqual({ kind: 'chat', chatId: 'c1' })
    expect(applyOpenChat(chatFromTodos, 'c1')).toBe(chatFromTodos)

    const chatInRoutines = applyOpenChat({ ...baseState(), mode: 'routines' }, 'c2')
    expect(chatInRoutines.mode).toBe('routines')
    expect(chatInRoutines.view).toEqual({ kind: 'chat', chatId: 'c2' })

    // chatDeleted leaves chat only if matching chatId.
    expect(applyChatDeleted(chatInRoutines, 'other')).toBe(chatInRoutines)
    expect(applyChatDeleted(chatInRoutines, 'c2').view).toEqual({ kind: 'empty' })

    // openChatInAgents clears overlays, sets agents mode, optionally sets jump (or preserves existing jump when omitted).
    const jumped = applyOpenChatInAgents(
      { ...baseState(), mode: 'workflows', archive: true, settings: { section: 'audit', usageChat: null } },
      'c3',
      { chatId: 'c3', itemId: 'i1', query: 'foo' }
    )
    expect(jumped.mode).toBe('agents')
    expect(jumped.archive).toBe(false)
    expect(jumped.settings).toBeNull()
    expect(jumped.view).toEqual({ kind: 'chat', chatId: 'c3' })
    expect(jumped.jump).toEqual({ chatId: 'c3', itemId: 'i1', query: 'foo' })
    expect(applyOpenChatInAgents(jumped, 'c3')).toBe(jumped) // omitted jump preserves existing jump

    // openRunChat clears settings/todos/inbox and sets agents mode, leaving archive untouched (exact App behaviour).
    const runChat = applyOpenRunChat(
      { ...baseState(), mode: 'routines', archive: true, settings: { section: 'usage', usageChat: null } },
      'c4'
    )
    expect(runChat.settings).toBeNull()
    expect(runChat.mode).toBe('agents')
    expect(runChat.archive).toBe(true)
    expect(runChat.view).toEqual({ kind: 'chat', chatId: 'c4' })

    // routeToChat + resolveRouteChat / resolveRouteChatMissing.
    const queued = applyRouteToChat({ ...baseState(), archive: true, todosPage: { taskId: 't1' } }, 'c5')
    expect(queued.archive).toBe(false)
    expect(queued.todosPage).toBeNull()
    expect(queued.routeChat).toBe('c5')
    expect(applyRouteToChat(queued, 'c5')).toBe(queued)

    const resolved = applyResolveRouteChat({ ...queued, mode: 'routines', settings: { section: 'general', usageChat: null } }, 'c5')
    expect(resolved.routeChat).toBeNull()
    expect(resolved.settings).toBeNull()
    expect(resolved.mode).toBe('agents')
    expect(resolved.view).toEqual({ kind: 'chat', chatId: 'c5' })

    const missing = applyResolveRouteChatMissing({ ...queued, view: { kind: 'chat', chatId: 'old' } })
    expect(missing.routeChat).toBeNull()
    expect(missing.view).toEqual({ kind: 'empty' })
    expect(applyResolveRouteChatMissing(missing)).toBe(missing)
  })

  it('single-slice writers keep identity when unchanged', () => {
    const s0 = baseState()
    const fn = (): void => {}
    expect(applyPendingNav(s0, null)).toBe(s0)
    const p = applyPendingNav(s0, fn)
    expect(p.pendingNav).toBe(fn)
    expect(applyPendingNav(p, fn)).toBe(p)

    expect(applyMode(s0, 'agents')).toBe(s0)
    expect(applyRouteChat(s0, null)).toBe(s0)
    expect(applyRoutineView(s0, null)).toBe(s0)
    expect(applyWorkflowsRoute(s0, { workflowId: null, runId: null })).toBe(s0)
    expect(applyAppsRouteId(s0, null)).toBe(s0)
    expect(applySettings(s0, null)).toBe(s0)
    expect(applyTodosPage(s0, null)).toBe(s0)
    expect(applyTodosView(s0, 'kanban')).toBe(s0)
    expect(applyTodosView(s0, 'grid').todosView).toBe('grid')

    const customFilter: BoardFilter = { text: 'bug', creator: 'user', assignee: 'all', priority: 'any' }
    expect(applyTodosFilter(s0, NO_FILTER)).toBe(s0)
    const f = applyTodosFilter(s0, customFilter)
    expect(f.todosFilter).toBe(customFilter)
    expect(applyTodosFilter(f, customFilter)).toBe(f)

    expect(applyMissionPage(s0, null)).toBe(s0)
    expect(applyJump(s0, null)).toBe(s0)
  })
})

describe('applyPopState and popStateSavedMode (every route)', () => {
  it('voice and mission overlays only update voicePage and missionPage', () => {
    const underlying: NavigationState = {
      ...baseState('/settings/vault'),
      view: { kind: 'chat', chatId: 'c1' }
    }
    const toVoice = parseLocation('/voice', '?start=1')
    expect(popStateSavedMode(underlying, toVoice)).toBeNull()
    const v = applyPopState(underlying, toVoice)
    expect(v.voicePage).toEqual({ start: true })
    expect(v.missionPage).toBeNull()
    expect(v.settings).toEqual({ section: 'vault', usageChat: null })
    expect(v.view).toEqual({ kind: 'chat', chatId: 'c1' })
    expect(applyPopState(v, toVoice)).toBe(v)

    const toMission = parseLocation('/mission')
    expect(popStateSavedMode(v, toMission)).toBeNull()
    const m = applyPopState(v, toMission)
    expect(m.voicePage).toBeNull()
    expect(m.missionPage).toEqual({ popout: false })
    expect(m.settings).toEqual({ section: 'vault', usageChat: null })
    expect(applyPopState(m, toMission)).toBe(m)
  })

  it('settings route preserves usageChat only when staying on the same section', () => {
    const s0: NavigationState = {
      ...baseState(),
      voicePage: { start: true },
      settings: { section: 'usage', usageChat: 'c1' }
    }
    const sameSec = parseLocation('/settings/usage')
    expect(popStateSavedMode(s0, sameSec)).toBeNull()
    const s1 = applyPopState(s0, sameSec)
    expect(s1.voicePage).toBeNull()
    expect(s1.settings).toEqual({ section: 'usage', usageChat: 'c1' })
    expect(applyPopState(s1, sameSec)).toBe(s1)

    const otherSec = parseLocation('/settings/general')
    const s2 = applyPopState(s1, otherSec)
    expect(s2.settings).toEqual({ section: 'general', usageChat: null })
  })

  it('routines route switches mode, clears overlays, and bumps newRoutineKey for /routines/new', () => {
    const s0: NavigationState = {
      ...baseState(),
      settings: { section: 'general', usageChat: null },
      archive: true,
      todosPage: { taskId: 't1' },
      inboxPage: { messageId: 'm1' }
    }
    const toList = parseLocation('/routines')
    expect(popStateSavedMode(s0, toList)).toBe('routines')
    const s1 = applyPopState(s0, toList)
    expect(s1.mode).toBe('routines')
    expect(s1.routineView).toBeNull()
    expect(s1.newRoutineKey).toBe(0)
    expect(s1.settings).toBeNull()
    expect(s1.archive).toBe(false)
    expect(s1.todosPage).toBeNull()
    expect(s1.inboxPage).toBeNull()
    expect(applyPopState(s1, toList)).toBe(s1)

    const toNew = parseLocation('/routines/new')
    const s2 = applyPopState(s1, toNew)
    expect(s2.routineView).toEqual({ id: null })
    expect(s2.newRoutineKey).toBe(1)
    // Popping to /routines/new again always bumps newRoutineKey.
    expect(applyPopState(s2, toNew).newRoutineKey).toBe(2)

    const toOne = parseLocation('/routines/r-5')
    const s3 = applyPopState(s2, toOne)
    expect(s3.routineView).toEqual({ id: 'r-5' })
    expect(s3.newRoutineKey).toBe(1)
    expect(applyPopState(s3, toOne)).toBe(s3)
  })

  it('todos and inbox routes clear sibling overlays, reset view to empty, and apply filterOnOpen for inbox', () => {
    const s0: NavigationState = {
      ...baseState(),
      settings: { section: 'about', usageChat: null },
      archive: true,
      inboxFilter: 'waiting',
      view: { kind: 'chat', chatId: 'c1' }
    }
    const toTodos = parseLocation('/todos/t-7')
    expect(popStateSavedMode(s0, toTodos)).toBeNull()
    const t = applyPopState(s0, toTodos)
    expect(t.todosPage).toEqual({ taskId: 't-7' })
    expect(t.settings).toBeNull()
    expect(t.archive).toBe(false)
    expect(t.inboxPage).toBeNull()
    expect(t.view).toEqual({ kind: 'empty' })
    expect(applyPopState(t, toTodos)).toBe(t)

    // Opening Inbox from closed resets filter to 'all'.
    const toInbox = parseLocation('/inbox')
    expect(popStateSavedMode(t, toInbox)).toBeNull()
    const i1 = applyPopState(t, toInbox)
    expect(i1.inboxPage).toEqual({ messageId: null })
    expect(i1.inboxFilter).toBe('all')
    expect(i1.todosPage).toBeNull()
    const i1Again = applyPopState(i1, toInbox)
    expect(i1Again.inboxPage).toEqual(i1.inboxPage)
    expect(i1Again).not.toBe(i1)

    // Already on Inbox with 'waiting': popping to /inbox keeps 'waiting', popping to /inbox/m1 resets to 'all'.
    const iWaiting = applyInboxFilter(i1, 'waiting')
    expect(applyPopState(iWaiting, toInbox).inboxFilter).toBe('waiting')
    const iMsg = applyPopState(iWaiting, parseLocation('/inbox/m1'))
    expect(iMsg.inboxPage).toEqual({ messageId: 'm1' })
    expect(iMsg.inboxFilter).toBe('all')
  })

  it('workflows and apps routes switch mode and save rail mode', () => {
    const s0 = baseState()
    const toWf = parseLocation('/workflows/w1/runs/r2/audit')
    expect(popStateSavedMode(s0, toWf)).toBe('workflows')
    const w = applyPopState(s0, toWf)
    expect(w.mode).toBe('workflows')
    expect(w.workflowsRoute).toEqual({ workflowId: 'w1', runId: 'r2', audit: true })
    expect(applyPopState(w, toWf)).toBe(w)

    const toApp = parseLocation('/apps/a9')
    expect(popStateSavedMode(w, toApp)).toBe('apps')
    const a = applyPopState(w, toApp)
    expect(a.mode).toBe('apps')
    expect(a.appsRouteId).toBe('a9')
    expect(applyPopState(a, toApp)).toBe(a)
  })

  it('archived routes open list (empty view) or queue archived chat via routeChat', () => {
    const s0: NavigationState = { ...baseState(), view: { kind: 'chat', chatId: 'c1' }, settings: { section: 'general', usageChat: null } }
    const toArchList = parseLocation('/archived')
    expect(popStateSavedMode(s0, toArchList)).toBeNull()
    const a1 = applyPopState(s0, toArchList)
    expect(a1.archive).toBe(true)
    expect(a1.settings).toBeNull()
    expect(a1.view).toEqual({ kind: 'empty' })
    expect(a1.routeChat).toBeNull()
    expect(applyPopState(a1, toArchList)).toBe(a1)

    const toArchChat = parseLocation('/archived/c-old')
    const a2 = applyPopState(s0, toArchChat)
    expect(a2.archive).toBe(true)
    expect(a2.routeChat).toBe('c-old')
    expect(a2.view).toEqual({ kind: 'chat', chatId: 'c1' }) // view untouched until routeChat resolves
    expect(applyPopState(a2, toArchChat)).toBe(a2)
  })

  it('root `/` backs out of Settings preserving view under it, or returns to Agents preserving editor from other modes', () => {
    // Back out of Settings to root: returns to view under Settings without changing archive/mode/view or saving rail mode.
    const inSettings: NavigationState = {
      ...baseState(),
      mode: 'routines',
      archive: true,
      settings: { section: 'general', usageChat: null },
      view: { kind: 'chat', chatId: 'c1' }
    }
    const root = parseLocation('/')
    expect(popStateSavedMode(inSettings, root)).toBeNull()
    const outSettings = applyPopState(inSettings, root)
    expect(outSettings.settings).toBeNull()
    expect(outSettings.mode).toBe('routines')
    expect(outSettings.archive).toBe(true)
    expect(outSettings.view).toEqual({ kind: 'chat', chatId: 'c1' })

    // Back from Routines to root while editor was left open in Agents: keeps editor view.
    const fromRoutinesEditor: NavigationState = {
      ...baseState(),
      mode: 'routines',
      view: { kind: 'editor', filePath: '/a/bot.md' }
    }
    expect(popStateSavedMode(fromRoutinesEditor, root)).toBe('agents')
    const keptEditor = applyPopState(fromRoutinesEditor, root)
    expect(keptEditor.mode).toBe('agents')
    expect(keptEditor.view).toEqual({ kind: 'editor', filePath: '/a/bot.md' })

    // Back from Agents while editor is open: resets view to empty.
    const clearedEditor = applyPopState(keptEditor, root)
    expect(clearedEditor.mode).toBe('agents')
    expect(clearedEditor.view).toEqual({ kind: 'empty' })
    expect(applyPopState(clearedEditor, root)).toBe(clearedEditor)

    // Back from Routines while chat was open: resets view to empty.
    const fromRoutinesChat: NavigationState = {
      ...baseState(),
      mode: 'routines',
      view: { kind: 'chat', chatId: 'c1' }
    }
    const clearedChat = applyPopState(fromRoutinesChat, root)
    expect(clearedChat.mode).toBe('agents')
    expect(clearedChat.view).toEqual({ kind: 'empty' })
  })

  it('`/chat/<id>` sets routeChat and clears archive/todos/inbox without touching settings', () => {
    const s0: NavigationState = {
      ...baseState(),
      settings: { section: 'general', usageChat: null },
      archive: true,
      todosPage: { taskId: 't1' },
      inboxPage: { messageId: 'm1' }
    }
    const toChat = parseLocation('/chat/c-9')
    expect(popStateSavedMode(s0, toChat)).toBeNull()
    const s1 = applyPopState(s0, toChat)
    expect(s1.routeChat).toBe('c-9')
    expect(s1.archive).toBe(false)
    expect(s1.todosPage).toBeNull()
    expect(s1.inboxPage).toBeNull()
    expect(s1.settings).toEqual({ section: 'general', usageChat: null }) // routeChat layout effect clears settings
    expect(applyPopState(s1, toChat)).toBe(s1)
  })
})

describe('createNavigationStore', () => {
  it('returns stable snapshot identity between changes and notifies once per action', () => {
    const saveRailMode = vi.fn()
    const store = createNavigationStore({
      initialLocation: parseLocation('/'),
      savedRailMode: 'agents',
      saveRailMode
    })
    const first = store.getState()
    expect(store.getState()).toBe(first)
    expect(saveRailMode).not.toHaveBeenCalled()

    const onChange = vi.fn()
    const unsub = store.subscribe(onChange)

    // Compound action notifies once.
    store.openArchived(true)
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(store.getState().archive).toBe(true)
    expect(store.getState().navOpen).toBe(true)

    // Repeating same transition is a no-op: stable identity, 0 notifications.
    const atArchived = store.getState()
    store.openArchived(true)
    expect(store.getState()).toBe(atArchived)
    expect(onChange).toHaveBeenCalledTimes(1)

    // switchMode to same mode clears archive without saving rail mode.
    store.switchMode('agents')
    expect(onChange).toHaveBeenCalledTimes(2)
    expect(store.getState().archive).toBe(false)
    expect(saveRailMode).not.toHaveBeenCalled()

    // switchMode to a different mode saves rail mode.
    store.switchMode('routines')
    expect(onChange).toHaveBeenCalledTimes(3)
    expect(store.getState().mode).toBe('routines')
    expect(saveRailMode).toHaveBeenCalledWith('routines')

    // toMode always saves rail mode, even when already on that mode.
    saveRailMode.mockClear()
    const atRoutines = store.getState()
    store.toMode('routines')
    expect(store.getState()).toBe(atRoutines)
    expect(onChange).toHaveBeenCalledTimes(3)
    expect(saveRailMode).toHaveBeenCalledWith('routines')

    // openEditor / openChat only save rail mode when leaving To-dos or Inbox.
    saveRailMode.mockClear()
    store.openEditor('/a/bot.md')
    expect(saveRailMode).not.toHaveBeenCalled()
    expect(store.getState().editorKey).toBe(1)
    store.openTodos()
    store.openEditor('/a/bot.md')
    expect(saveRailMode).toHaveBeenCalledWith('agents')
    expect(store.getState().editorKey).toBe(2)

    saveRailMode.mockClear()
    store.openChat('c1')
    expect(saveRailMode).not.toHaveBeenCalled()
    store.openInbox()
    store.openChat('c1')
    expect(saveRailMode).toHaveBeenCalledWith('agents')

    // newWorkflow and goToNewWorkflow share one strictly growing `fresh` counter.
    store.newWorkflow()
    expect(store.getState().workflowsRoute).toEqual({ workflowId: null, runId: null, fresh: 1 })
    store.goToNewWorkflow()
    expect(store.getState().mode).toBe('workflows')
    expect(store.getState().workflowsRoute).toEqual({ workflowId: null, runId: null, fresh: 2 })
    expect(saveRailMode).toHaveBeenLastCalledWith('workflows')

    // applyPopState calls saveRailMode only for mode-setting routes.
    saveRailMode.mockClear()
    store.applyPopState(parseLocation('/settings/general'))
    expect(saveRailMode).not.toHaveBeenCalled()
    store.applyPopState(parseLocation('/'))
    expect(saveRailMode).not.toHaveBeenCalled() // backed out of Settings
    store.applyPopState(parseLocation('/'))
    expect(saveRailMode).toHaveBeenCalledWith('agents')
    expect(onChange).toHaveBeenCalledTimes(14)

    unsub()
    store.togglePalette()
    expect(onChange).toHaveBeenCalledTimes(14)
  })

  it('notifies all active subscribers once per action and respects unsubscribe during notification', () => {
    const store = createNavigationStore({
      initialLocation: parseLocation('/'),
      savedRailMode: 'agents'
    })
    const a = vi.fn()
    const b = vi.fn()
    let offA: (() => void) | null = null
    offA = store.subscribe(() => {
      a()
      offA?.()
    })
    const offB = store.subscribe(b)

    store.togglePalette()
    expect(a).toHaveBeenCalledTimes(1)
    expect(b).toHaveBeenCalledTimes(1)

    store.togglePalette()
    expect(a).toHaveBeenCalledTimes(1)
    expect(b).toHaveBeenCalledTimes(2)

    offB()
    store.togglePalette()
    expect(b).toHaveBeenCalledTimes(2)
  })
})
