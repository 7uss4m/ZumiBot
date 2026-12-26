import type { TurnEta } from '@zumibot/shared/turnEta'
import type { SideQuestion } from '@zumibot/shared/btw'
import type { ChatConflictMap } from '@zumibot/shared/conflicts'
import type { TurnCost } from '@zumibot/shared/missionControl'
import type { WelcomeDigest } from '@zumibot/shared/welcomeBack'
import { attachmentUrl } from '@zumibot/shared/attachments'
import type { DesktopBridge, DesktopCursor } from '@zumibot/shared/desktop'
import type { NotifyClear, NotifyPayload } from '@zumibot/shared/notify'
import type { RoutinesSnapshot } from '@zumibot/shared/routines'
import type { SectionList, SidebarLayout } from '@zumibot/shared/sidebarLayout'
import type { TerminalInfo } from '@zumibot/shared/terminals'
import type { AgentRename, ZumiBotApi, WirePush } from '@zumibot/shared/types'
import type { VoiceStatus } from '@zumibot/shared/voice'
import type { UpdateStatus } from '@zumibot/shared/update'
import type { WorkflowsSnapshot } from '@zumibot/shared/workflows'
import type { RpcClient } from './rpc'
import { redirectToLogin, setSigningOut } from './signedOut'
import { uploadFile } from './upload'

export type FolderPickerOpener = (start: string) => Promise<string | null>

interface FolderStart {
  fixed: boolean
  path: string
}

export function createApi(
  rpc: RpcClient,
  o: {
    fetch: typeof fetch
    desktop: DesktopBridge | null
    /** The island's or a popout's bridge, which opens attachments through the shell when there is no `desktop`. */
    fileOpener?: { openAttachment(url: string, name: string): Promise<boolean> } | null
    openWindow(url: string): void
    folderPicker: FolderPickerOpener
    /** Installs (or with null removes) the browser's leave-page warning. */
    setBeforeUnload?(handler: ((e: BeforeUnloadEvent) => string) | null): void
    assignLocation?(url: string): void
  }
): ZumiBotApi {
  const call = <T>(method: string, ...args: unknown[]): Promise<T> => rpc.call(method, args) as Promise<T>
  const logout = async (path: string): Promise<void> => {
    setSigningOut(true)
    try {
      await o.fetch(path, { method: 'POST' })
    } catch (err) {
      setSigningOut(false) // still signed in: an expiry later redirects as ever
      throw err
    }
    redirectToLogin(o.assignLocation, false) // the user chose to leave: keep no drafts
  }

  return {
    btw: {
      ask: (chatId, question, id) => call('btw:ask', chatId, question, id),
      follow: (chatId, threadId, question, id) => call('btw:follow', chatId, threadId, question, id),
      list: (chatId) => call('btw:list', chatId),
      stop: (chatId, id) => call('btw:stop', chatId, id),
      again: (chatId, id) => call('btw:again', chatId, id),
      onChanged: (cb) => rpc.on('btw:changed', (p: { chatId: string; entry: SideQuestion }) => cb(p))
    },
    browsers: {
      status: (agent) => call('browsers:status', agent),
      clear: (agent) => call('browsers:clear', agent)
    },
    // Status never starts a desktop; clear stops it and deletes its home folder. The live view has its own socket.
    desktops: {
      status: (agent) => call('desktops:status', agent),
      clear: (agent) => call('desktops:clear', agent),
      onCursor: (cb) => rpc.on('desktops:cursor', (c: DesktopCursor) => cb(c))
    },
    codexInfo: () => call('agents:codexInfo'),
    agyInfo: () => call('agents:agyInfo'),
    ollamaInfo: () => call('agents:ollamaInfo'),
    grokInfo: () => call('agents:grokInfo'),
    screenAnswer: (chatId, requestId, kind) => call('screen:answer', chatId, requestId, kind),
    tabAnswer: (chatId, requestId, allow) => call('tab:answer', chatId, requestId, allow),
    webTab: {
      result: (id, result) => call('webtab:result', id, result),
      ended: (key, code) => call('webtab:ended', key, code),
      onBegin: (cb) => rpc.on('webtab:begin', cb as (p: never) => void),
      onCommand: (cb) => rpc.on('webtab:command', cb as (p: never) => void),
      onEnd: (cb) => rpc.on('webtab:end', cb as (p: never) => void)
    },
    inputAnswer: (chatId, requestId, value) => call('input:answer', chatId, requestId, value),
    agents: {
      list: () => call('agents:list'),
      read: (filePath) => call('agents:read', filePath),
      save: (originalFilePath, raw) => call('agents:save', originalFilePath, raw),
      duplicate: (filePath) => call('agents:duplicate', filePath),
      trash: (filePath) => call('agents:trash', filePath),
      onChanged: (cb) => rpc.on('agents:changed', (r: AgentRename[] | undefined) => cb(r ?? [])),
      testAcp: (agentName) => call('agents:testAcp', agentName),
      acpLaunch: (agentName) => call('agents:acpLaunch', agentName),
      testAgui: (agentName) => call('agents:testAgui', agentName),
      aguiLaunch: (agentName) => call('agents:aguiLaunch', agentName),
      // The third argument is sent only for a chat that runs on a native engine, so an older call keeps its two arguments.
      engineCommands: (agent, folder, runOn) =>
        runOn ? call('agents:engineCommands', agent, folder, runOn) : call('agents:engineCommands', agent, folder)
    },
    chats: {
      list: () => call('chats:list'),
      create: (agentName, cwd) => call('chats:create', agentName, cwd),
      createVoice: (agentName) => call('chats:createVoice', agentName),
      createGroup: (members, cwd, role, mode) => call('chats:createGroup', members, cwd, role, mode),
      setRole: (chatId, role) => call('chats:setRole', chatId, role),
      setMembers: (chatId, members) => call('chats:setMembers', chatId, members),
      items: (chatId, before, until) => call('chats:items', chatId, before, until),
      pending: () => call('chats:pending'),
      search: (query, offset) => call('chats:search', query, offset),
      // Settles when the whole agent turn ends, so it is returned untouched (no timeout, no wrapping).
      // Only the arguments in use are sent, so every older call keeps its exact shape.
      send: (chatId, text, attachmentIds, replyTo, messageId, command, steer, picks, tab) =>
        tab
          ? call('chats:send', chatId, text, attachmentIds, replyTo, messageId, command, steer, picks, tab)
          : picks?.length
            ? call('chats:send', chatId, text, attachmentIds, replyTo, messageId, command, steer, picks)
            : steer
              ? call('chats:send', chatId, text, attachmentIds, replyTo, messageId, command, steer)
              : call('chats:send', chatId, text, attachmentIds, replyTo, messageId, command),
      sendTask: (chatId, taskId) => call('chats:sendTask', chatId, taskId),
      dropTask: (chatId, taskId) => call('chats:dropTask', chatId, taskId),
      edit: (chatId, itemId, text, command) => call('chats:edit', chatId, itemId, text, command),
      resend: (chatId, itemId) => call('chats:resend', chatId, itemId),
      switchVersion: (chatId, itemId, index) => call('chats:switchVersion', chatId, itemId, index),
      fork: (chatId, itemId) => call('chats:fork', chatId, itemId),
      outline: (chatId, query) => call('chats:outline', chatId, query),
      branchTree: (chatId) => call('chats:branchTree', chatId),
      branchItems: (chatId, path) => call('chats:branchItems', chatId, path),
      showBranch: (chatId, path) => call('chats:showBranch', chatId, path),
      summarizeRoom: (chatId) => call('chats:summarizeRoom', chatId),
      cancelSummary: (chatId) => call('chats:cancelSummary', chatId),
      cloneRoom: (chatId, title, handoff) => call('chats:cloneRoom', chatId, title, handoff),
      summarizeChat: (chatId, agentName) => call('chats:summarizeChat', chatId, agentName),
      continueOn: (chatId, engine) => call('chats:continueOn', chatId, engine),
      continueChat: (chatId, agentName, title, handoff) => call('chats:continueChat', chatId, agentName, title, handoff),
      compact: (chatId, note, agent) => call('chats:compact', chatId, note, agent),
      setModel: (chatId, model) => call('chats:setModel', chatId, model),
      setPermissionMode: (chatId, mode) => call('chats:setPermissionMode', chatId, mode),
      allowBlocked: (chatId, toolUseId, prefixes, scope, folders = []) =>
        call('chats:allowBlocked', chatId, toolUseId, prefixes, scope, folders),
      setEffort: (chatId, effort) => call('chats:setEffort', chatId, effort),
      setCheck: (chatId, check) => call('chats:setCheck', chatId, check),
      stopGoal: (chatId) => call('chats:stopGoal', chatId),
      cancelResume: (chatId) => call('chats:cancelResume', chatId),
      continueNow: (chatId) => call('chats:continueNow', chatId),
      later: (chatId, text, timeZone) => call('chats:later', chatId, text, timeZone),
      laterCancel: (chatId, id) => call('chats:laterCancel', chatId, id),
      laterNow: (chatId, id) => call('chats:laterNow', chatId, id),
      stop: (chatId) => call('chats:stop', chatId),
      handBack: (chatId) => call('chats:handBack', chatId),
      pause: (chatId) => call('chats:pause', chatId),
      resume: (chatId) => call('chats:resume', chatId),
      answer: (chatId, requestId, decision, agent) => call('chats:answer', chatId, requestId, decision, agent),
      answerQuestions: (chatId, requestId, answers, agent) => call('chats:answerQuestions', chatId, requestId, answers, agent),
      answerPlan: (chatId, requestId, approve, feedback, agent) => call('chats:answerPlan', chatId, requestId, approve, feedback, agent),
      answerPeerReply: (chatId, itemId, a) => call('chats:answerPeerReply', chatId, itemId, a),
      rename: (chatId, title) => call('chats:rename', chatId, title),
      renameWithAi: (chatId) => call('chats:renameWithAi', chatId),
      react: (chatId, itemId, emoji) => call('chats:react', chatId, itemId, emoji),
      markUnread: (chatId, itemId) => call('chats:markUnread', chatId, itemId),
      catchUp: (chatId, since) => call('chats:catchUp', chatId, since),
      rewrite: (chatId, draft) => call('chats:rewrite', chatId, draft),
      archive: (chatId, on) => call('chats:archive', chatId, on),
      setMuted: (chatId, on) => call('chats:setMuted', chatId, on),
      remove: (chatId) => call('chats:remove', chatId),
      gitStatus: (chatId) => call('chats:gitStatus', chatId),
      gitChanges: (chatId, scope) => call('chats:gitChanges', chatId, scope ?? null),
      gitDiff: (chatId, path, scope, area) => call('chats:gitDiff', chatId, path, scope ?? null, area ?? null),
      gitStage: (chatId, top, paths) => call('chats:gitStage', chatId, top, paths),
      gitUnstage: (chatId, top, paths) => call('chats:gitUnstage', chatId, top, paths),
      gitDiscard: (chatId, top, paths) => call('chats:gitDiscard', chatId, top, paths),
      gitCommit: (chatId, top, message, stageAll) => call('chats:gitCommit', chatId, top, message, stageAll),
      gitCommitMessage: (chatId) => call('chats:gitCommitMessage', chatId),
      tour: (chatId, scope) => call('chats:tour', chatId, scope),
      tourStart: (chatId, scope) => call('chats:tourStart', chatId, scope),
      tourCancel: (chatId) => call('chats:tourCancel', chatId),
      onTour: (cb) => rpc.on('chats:tour', (e: { chatId: string }) => cb(e)),
      conflicts: () => call('chats:conflicts'),
      onConflicts: (cb) => rpc.on('chats:conflicts', (c: ChatConflictMap) => cb(c)),
      turnEtas: () => call('chats:turnEtas'),
      onTurnEta: (cb) => rpc.on('chats:turnEta', (e: TurnEta) => cb(e)),
      turnCosts: () => call('chats:turnCosts'),
      onTurnCost: (cb) => rpc.on('chats:turnCost', (c: TurnCost) => cb(c)),
      onPush: (cb) => rpc.on('chats:push', (p: WirePush) => cb(p))
    },
    attachments: {
      stageBytes: (name, bytes) => uploadFile(o.fetch, name, bytes),
      stageRef: (ref) => call('attachments:stageRef', ref),
      discard: (id) => call('attachments:discard', id),
      // A file the server no longer has answers 404: false, so the UI shows "File missing". The desktop shell opens it natively, the browser in a tab.
      open: async (chatId, id, name) => {
        const url = attachmentUrl(chatId, id)
        try {
          if ((await o.fetch(url, { method: 'HEAD' })).status === 404) return false
        } catch {
          // offline: let the open attempt report it
        }
        if (o.desktop) return o.desktop.openAttachment(url, name)
        if (o.fileOpener) return o.fileOpener.openAttachment(url, name)
        o.openWindow(url)
        return true
      }
    },
    app: {
      pickFolder: async (agentName) => {
        const start = await call<FolderStart>('app:folderStart', agentName)
        return start.fixed ? start.path : o.folderPicker(start.path)
      },
      newChatFolder: async (agentName) => (await call<FolderStart>('app:folderStart', agentName)).path,
      lastFolder: (agentName) => call('app:lastFolder', agentName),
      lastGroupFolder: () => call('app:lastGroupFolder'),
      gitFolder: (cwd) => call('app:gitFolder', cwd),
      setWorktreeFolder: (cwd, on) => call('app:setWorktreeFolder', cwd, on),
      claudeStatus: () => call('app:claudeStatus'),
      setClaudePath: (path) => call('app:setClaudePath', path),
      getTheme: () => call('app:getTheme'),
      setTheme: (theme) => {
        o.desktop?.setTheme(theme)
        return call('app:setTheme', theme)
      },
      getAccent: () => call('app:getAccent'),
      setAccent: (accent) => call('app:setAccent', accent),
      getHouseStyle: () => call('app:getHouseStyle'),
      setHouseStyle: (on) => call('app:setHouseStyle', on),
      getAckLine: () => call('app:getAckLine'),
      setAckLine: (on) => call('app:setAckLine', on),
      getAiTitles: () => call('app:getAiTitles'),
      setAiTitles: (on) => call('app:setAiTitles', on),
      getWelcomeBack: () => call('app:getWelcomeBack'),
      setWelcomeBack: (on) => call('app:setWelcomeBack', on),
      getAutoskill: () => call('app:getAutoskill'),
      setAutoskill: (on) => call('app:setAutoskill', on),
      getSuggestedReplies: () => call('app:getSuggestedReplies'),
      setSuggestedReplies: (on) => call('app:setSuggestedReplies', on),
      onSuggestedRepliesChanged: (cb) => rpc.on('app:suggestedReplies', (p: { on: boolean }) => cb(p.on)),
      getUiPrefs: () => call('app:getUiPrefs'),
      setUiPrefs: (patch) => call('app:setUiPrefs', patch),
      onUiPrefsChanged: (cb) => rpc.on('app:uiPrefs', cb),
      getKeepWarm: () => call('app:getKeepWarm'),
      setKeepWarm: (v) => call('app:setKeepWarm', v),
      setTimeZone: (tz) => call('app:setTimeZone', tz),
      account: () => call('app:account'),
      claudeProfiles: () => call('app:claudeProfiles'),
      switchClaudeProfile: (id) => call('app:switchClaudeProfile', id),
      setEditorDirty: (dirty) => {
        if (o.desktop) return o.desktop.setEditorDirty(dirty)
        // The browser asks before the tab closes or reloads with unsaved edits.
        o.setBeforeUnload?.(dirty ? (e) => (e.preventDefault(), '') : null)
      },
      onSaveBeforeClose: (cb) => o.desktop?.onSaveBeforeClose(cb) ?? (() => {})
    },
    sections: {
      get: (list) => call('sections:get', list),
      save: (list, layout) => call('sections:save', list, layout),
      onChanged: (cb) => rpc.on('sections:changed', (p: { list: SectionList; layout: SidebarLayout }) => cb(p.list, p.layout))
    },
    sidebar: {
      get: () => call('sidebar:get'),
      save: (layout) => call('sidebar:save', layout),
      onChanged: (cb) => rpc.on('sidebar:changed', (l: SidebarLayout) => cb(l))
    },
    memory: {
      list: (agent) => call('memory:list', agent),
      save: (agent, file, input, modified) => call('memory:save', agent, file, input, modified),
      remove: (agent, file, modified) => call('memory:remove', agent, file, modified),
      onChanged: (cb) => rpc.on('memory:changed', (p: { agent: string }) => cb(p.agent))
    },
    approvals: {
      list: (agentName) => call('approvals:list', agentName),
      remove: (agentName, key) => call('approvals:remove', agentName, key),
      addCli: (agentName, kind, value) => call('approvals:addCli', agentName, kind, value),
      suggest: (agentName, command) => call('approvals:suggest', agentName, command),
      onChanged: (cb) => rpc.on('approvals:changed', (p: { agent: string }) => cb(p.agent))
    },
    routines: {
      list: () => call('routines:list'),
      save: (input, meta) => call('routines:save', input, ...(meta ? [meta] : [])),
      remove: (id) => call('routines:remove', id),
      history: (id) => call('routines:history', id),
      version: (id, versionId) => call('routines:version', id, versionId),
      duplicate: (id) => call('routines:duplicate', id),
      setEnabled: (id, on) => call('routines:setEnabled', id, on),
      runNow: (id) => call('routines:runNow', id),
      draftWebhook: () => call('routines:draftWebhook'),
      dropDraft: (id) => call('routines:dropDraft', id),
      webhook: (id) => call('routines:webhook', id),
      newSecret: (id) => call('routines:newSecret', id),
      onChanged: (cb) => rpc.on('routines:changed', (s: RoutinesSnapshot) => cb(s))
    },
    workflows: {
      list: () => call('workflows:list'),
      getRun: (runId) => call('workflows:getRun', runId),
      save: (input, meta) => call('workflows:save', input, ...(meta ? [meta] : [])),
      remove: (id) => call('workflows:remove', id),
      history: (id) => call('workflows:history', id),
      version: (id, versionId) => call('workflows:version', id, versionId),
      duplicate: (id) => call('workflows:duplicate', id),
      setEnabled: (id, on) => call('workflows:setEnabled', id, on),
      run: (id, input) => call('workflows:run', id, input),
      stop: (runId) => call('workflows:stop', runId),
      continueCap: (runId) => call('workflows:continueCap', runId),
      retry: (runId, visitId, itemId) => call('workflows:retry', runId, visitId, ...(itemId === undefined ? [] : [itemId])),
      approve: (runId, visitId, ok, text, note) => call('workflows:approve', runId, visitId, ok, text, note),
      testStep: (draft, stepId, input) => call('workflows:testStep', draft, stepId, input),
      draftWebhook: () => call('workflows:draftWebhook'),
      dropDraft: (id) => call('workflows:dropDraft', id),
      webhook: (id) => call('workflows:webhook', id),
      newSecret: (id) => call('workflows:newSecret', id),
      approvals: () => call('workflows:approvals'),
      checkMail: (trigger) => call('workflows:checkMail', trigger),
      runFromChat: (chatId, text, workflowId) => call('workflows:runFromChat', chatId, text, workflowId ?? null),
      onChanged: (cb) => rpc.on('workflows:changed', (s: WorkflowsSnapshot) => cb(s))
    },
    inbox: {
      messages: () => call('inbox:messages'),
      archive: (id, on) => call('inbox:archive', id, on),
      remove: (id) => call('inbox:remove', id),
      restore: (id) => call('inbox:restore', id),
      seen: (at) => call('inbox:seen', at),
      onChanged: (cb) => rpc.on('inbox:changed', () => cb())
    },
    recordings: {
      list: () => call('recordings:list'),
      get: (id) => call('recordings:get', id),
      save: (id, title, steps) => call('recordings:save', { id, title, steps }),
      remove: (id) => call('recordings:remove', id),
      onChanged: (cb) => rpc.on('recordings:changed', () => cb())
    },
    autoskill: {
      list: () => call('autoskill:list'),
      accept: (id) => call('autoskill:accept', id),
      dismiss: (id) => call('autoskill:dismiss', id),
      onChanged: (cb) => rpc.on('autoskill:changed', () => cb())
    },
    coach: {
      list: () => call('coach:list'),
      apply: (id, target, rule, hash) => call('coach:apply', id, target, rule, hash),
      applyMany: (items) => call('coach:applyMany', items),
      dismiss: (id) => call('coach:dismiss', id),
      dismissMany: (ids) => call('coach:dismissMany', ids),
      undo: (id) => call('coach:undo', id),
      reviewWeek: () => call('coach:reviewWeek'),
      weekDownCount: () => call('coach:weekDownCount'),
      onChanged: (cb) => rpc.on('coach:changed', () => cb())
    },
    embeds: {
      list: () => call('embeds:list'),
      save: (id, input) => call('embeds:save', id, input),
      remove: (id) => call('embeds:remove', id),
      rotateKey: (id) => call('embeds:rotateKey', id),
      status: () => call('embeds:status')
    },
    welcome: {
      get: () => call('welcome:get'),
      active: () => call('welcome:active'),
      dismiss: () => call('welcome:dismiss'),
      onChanged: (cb) => rpc.on('welcome:changed', (p: { digest: WelcomeDigest | null }) => cb(p.digest))
    },
    ratings: {
      list: (chatId) => call('ratings:list', chatId),
      set: (chatId, itemId, rating, note) => call('ratings:set', chatId, itemId, rating, note),
      onChanged: (cb) => rpc.on('ratings:changed', (p: { chatId: string }) => cb(p.chatId))
    },
    twin: {
      status: () => call('twin:status'),
      set: (patch) => call('twin:set', patch),
      entries: (limit) => call('twin:entries', limit),
      review: (entryId, verdict, correction) => call('twin:review', entryId, verdict, correction),
      learn: () => call('twin:learn'),
      onChanged: (cb) => rpc.on('twin:changed', () => cb())
    },
    whiteboard: {
      get: (chatId) => call('whiteboard:get', chatId),
      save: (chatId, board) => call('whiteboard:save', chatId, board),
      apply: (chatId, board, by) => call('whiteboard:apply', chatId, board, by),
      onChanged: (cb) => rpc.on('whiteboard:changed', (p: { chatId: string }) => cb(p.chatId))
    },
    autopilot: {
      list: () => call('autopilot:list'),
      start: (chatId, text) => call('autopilot:start', chatId, text),
      answerSpec: (id, answer) => call('autopilot:answerSpec', id, answer),
      answerPlan: (id, answer) => call('autopilot:answerPlan', id, answer),
      control: (id, action) => call('autopilot:control', id, action),
      dismissReport: (id) => call('autopilot:dismissReport', id),
      readSpec: (id) => call('autopilot:readSpec', id),
      saveSpec: (id, text) => call('autopilot:saveSpec', id, text),
      onChanged: (cb) => rpc.on('autopilot:changed', () => cb())
    },
    reminders: {
      list: () => call('reminders:list'),
      add: (o) => call('reminders:add', o),
      edit: (id, o) => call('reminders:edit', id, o),
      snooze: (id, how, timeZone) => call('reminders:snooze', id, how, timeZone),
      done: (id) => call('reminders:done', id),
      cancel: (id) => call('reminders:cancel', id),
      onChanged: (cb) => rpc.on('reminders:changed', () => cb())
    },
    remembering: {
      get: () => call('remembering:get'),
      set: (s) => call('remembering:set', s),
      forget: (routineId) => call('remembering:forget', routineId),
      onChanged: (cb) => rpc.on('remembering:changed', () => cb())
    },
    shares: {
      create: (chatId, o) => call('shares:create', chatId, o),
      list: (chatId) => call('shares:list', chatId),
      revoke: (id) => call('shares:revoke', id)
    },
    miniapps: {
      list: () => call('miniapps:list'),
      pin: (input) => call('miniapps:pin', input),
      update: (id, patch) => call('miniapps:update', id, patch),
      remove: (id) => call('miniapps:remove', id),
      getState: (id) => call('miniapps:getState', id),
      setState: (id, state) => call('miniapps:setState', id, state),
      getData: (id) => call('miniapps:getData', id),
      setData: (id, value) => call('miniapps:setData', id, value),
      readFile: (o) => call('miniapps:readFile', o),
      sendPrompt: (o) => call('miniapps:sendPrompt', o),
      runWorkflow: (o) => call('miniapps:runWorkflow', o),
      ask: (o) => call('miniapps:ask', o),
      confirmAsk: (o) => call('miniapps:confirmAsk', o),
      setRefresh: (id, every, timeZone) =>
        timeZone === undefined ? call('miniapps:setRefresh', id, every) : call('miniapps:setRefresh', id, every, timeZone),
      refreshNow: (id) => call('miniapps:refreshNow', id),
      reportError: (id, message) => call('miniapps:reportError', id, message),
      reviewShare: (appId) => call('miniapps:reviewShare', appId),
      share: (appId, o) => call('miniapps:share', appId, o),
      shares: (appId) => call('miniapps:shares', appId),
      revokeShare: (linkId) => call('miniapps:revokeShare', linkId),
      resumeShare: (linkId, o) => call('miniapps:resumeShare', linkId, o),
      resumeData: (appId) => call('miniapps:resumeData', appId),
      onChanged: (cb) => rpc.on('miniapps:changed', () => cb()),
      onDataChanged: (cb) => rpc.on('miniapps:dataChanged', (e) => cb(e)),
      onSharesChanged: (cb) => rpc.on('miniapps:sharesChanged', (e) => cb(e))
    },
    invites: {
      create: (o) => call('invites:create', o),
      list: (scope) => call('invites:list', scope),
      revoke: (id) => call('invites:revoke', id),
      onChanged: (cb) => rpc.on('invites:changed', () => cb())
    },
    local: {
      status: () => call('local:status'),
      save: (patch) => call('local:save', patch),
      check: () => call('local:check')
    },
    jev: {
      status: () => call('jev:status'),
      setKey: (key) => call('jev:setKey', key),
      setSwitches: (patch) => call('jev:setSwitches', patch),
      check: () => call('jev:check'),
      suggestAgent: (text) => call('jev:suggestAgent', text)
    },
    voice: {
      status: () => call('voice:status'),
      set: (patch) => call('voice:set', patch),
      check: () => call('voice:check'),
      onChanged: (cb) => rpc.on('voice:changed', (s: VoiceStatus) => cb(s))
    },
    channels: {
      status: () => call('channels:status'),
      setToken: (platform, token, appToken) => call('channels:setToken', platform, token, appToken),
      setSharedCards: (platform, on) => call('channels:setSharedCards', platform, on),
      setNotify: (platform, toggles) => call('channels:setNotify', platform, toggles),
      setQuietHours: (platform, on) => call('channels:setQuietHours', platform, on),
      removeToken: (platform) => call('channels:removeToken', platform),
      setRun: (platform, on) => call('channels:setRun', platform, on),
      pairStart: (platform) => call('channels:pairStart', platform),
      pairCancel: (platform) => call('channels:pairCancel', platform),
      unpair: (platform) => call('channels:unpair', platform),
      setAgents: (platform, names) => call('channels:setAgents', platform, names),
      link: (chatId, platform) => call('channels:link', chatId, platform),
      unlink: (chatId) => call('channels:unlink', chatId),
      onChanged: (cb) => rpc.on('channels:changed', () => cb())
    },
    teleport: {
      options: (chatId) => call('teleport:options', chatId),
      check: (chatId, to, folder) => call('teleport:check', chatId, to, folder),
      move: (chatId, to, o) => call('teleport:move', chatId, to, o),
      bringBack: (chatId, o) => call('teleport:bringBack', chatId, o),
      cancel: (chatId) => call('teleport:cancel', chatId),
      unlock: (chatId) => call('teleport:unlock', chatId),
      onProgress: (cb) => rpc.on('teleport:progress', (e: import('@zumibot/shared/teleport').TeleportProgress) => cb(e))
    },
    webPick: {
      list: () => call('webpick:list'),
      pair: () => call('webpick:pair'),
      remove: (id) => call('webpick:remove', id),
      record: (chatId, element) => call('webpick:record', chatId, element),
      discard: (chatId, ids) => call('webpick:discard', chatId, ids),
      onChanged: (cb) => rpc.on('webpick:changed', (v: import('@zumibot/shared/webPick').WebPickView) => cb(v))
    },
    peers: {
      list: () => call('peers:list'),
      invite: (o) => call('peers:invite', o),
      add: (code, label, mine) => call('peers:add', code, label, mine),
      updateInbound: (id, patch) => call('peers:updateInbound', id, patch),
      updateOutbound: (id, patch) => call('peers:updateOutbound', id, patch),
      removeInbound: (id) => call('peers:removeInbound', id),
      removeOutbound: (id) => call('peers:removeOutbound', id),
      refresh: (id) => call('peers:refresh', id),
      setHub: (peerId, modules) => call('peers:setHub', peerId, modules),
      retryHub: () => call('peers:retryHub'),
      onChanged: (cb) => rpc.on('peers:changed', (v: import('@zumibot/shared/peers').PeersView) => cb(v))
    },
    vault: {
      status: () => call('vault:status'),
      keyFile: () => call('vault:keyFile'),
      list: () => call('vault:list'),
      reveal: (id, field) => call('vault:reveal', id, field),
      save: (input, updatedAt) => call('vault:save', input, updatedAt),
      delete: (id) => call('vault:delete', id),
      removeApproval: (id, site, frameSite) => call('vault:removeApproval', id, site, frameSite),
      reset: () => call('vault:reset'),
      answer: (chatId, requestId, decision) => call('vault:answer', chatId, requestId, decision),
      onChanged: (cb) => rpc.on('vault:changed', () => cb())
    },
    backup: {
      startRestore: () => call('backup:startRestore'),
      inspect: (id) => call('backup:inspect', id),
      restore: (id, opts) => call('backup:restore', id, opts),
      cancel: (id) => call('backup:cancel', id)
    },
    update: {
      status: () => call('update:status'),
      check: () => call('update:check'),
      install: (opts) => call('update:install', opts),
      rollBack: (opts) => call('update:rollBack', opts),
      busy: () => call('update:busy'),
      onChanged: (cb) => rpc.on('update:changed', (s: UpdateStatus) => cb(s))
    },
    diagnostics: {
      report: () => call('diagnostics:report'),
      servers: (refresh) => call('diagnostics:servers', refresh ?? null),
      markChecked: () => call('diagnostics:markChecked')
    },
    audit: {
      list: (filter, cursor, limit) => call('audit:list', filter, cursor, limit ?? null),
      get: (id, at) => call('audit:get', id, at),
      facets: () => call('audit:facets'),
      status: () => call('audit:status'),
      verify: () => call('audit:verify'),
      setCap: (bytes) => call('audit:setCap', bytes),
      onChanged: (cb) => rpc.on('audit:changed', () => cb())
    },
    packs: {
      exportPlan: (agent) => call('packs:exportPlan', agent),
      exportPreview: (req) => call('packs:exportPreview', req),
      install: (token, choices) => call('packs:install', token, choices),
      discard: (token) => call('packs:discard', token)
    },
    isolation: {
      status: (fresh) => call('isolation:status', fresh ?? false),
      get: (agent) => call('isolation:get', agent),
      set: (agent, isolation) => call('isolation:set', agent, isolation)
    },
    // JSON has no undefined, so an optional argument goes as null.
    extensions: {
      loadout: (folder, agent, refresh) => call('extensions:loadout', folder, agent, refresh ?? false),
      server: (folder, scope, name) => call('extensions:server', folder, scope, name),
      saveServer: (folder, scope, name, input, prevName, stamp) =>
        call('extensions:saveServer', folder, scope, name, input, prevName ?? null, stamp ?? null),
      removeServer: (folder, scope, name) => call('extensions:removeServer', folder, scope, name),
      setPlugin: (id, enabled) => call('extensions:setPlugin', id, enabled),
      skill: (scope, folder, name) => call('extensions:skill', scope, folder, name),
      saveSkill: (scope, folder, input) => call('extensions:saveSkill', scope, folder, input),
      removeSkill: (scope, folder, name) => call('extensions:removeSkill', scope, folder, name),
      setSkill: (name, on) => call('extensions:setSkill', name, on),
      saveHook: (file, folder, input, stamp) => call('extensions:saveHook', file, folder, input, stamp),
      removeHook: (file, folder, event, at, stamp) => call('extensions:removeHook', file, folder, event, at, stamp),
      onChanged: (cb) => rpc.on('extensions:changed', () => cb())
    },
    connectors: {
      list: (refresh) => call('connectors:list', refresh ?? false),
      setAgent: (id, agent, on) => call('connectors:setAgent', id, agent, on),
      setRemember: (id, on) => call('connectors:setRemember', id, on),
      onChanged: (cb) => rpc.on('connectors:changed', () => cb())
    },
    files: {
      list: (chatId) => call('files:list', chatId),
      restore: (chatId, path, fromId, toId) => call('files:restore', chatId, path, fromId, toId),
      revertPreview: (chatId, fromItemId) => call('files:revertPreview', chatId, fromItemId),
      revert: (chatId, fromItemId, paths) => call('files:revert', chatId, fromItemId, paths)
    },
    media: {
      resolve: (chatId, paths) => call('media:resolve', chatId, paths)
    },
    todos: {
      board: () => call('todos:board'),
      list: (chatId) => call('todos:list', chatId),
      add: (text, chatId) => call('todos:add', text, chatId),
      create: (input) => call('todos:create', input),
      check: (ids, done) => call('todos:check', ids, done),
      remove: (ids) => call('todos:remove', ids),
      restore: (ids) => call('todos:restore', ids),
      edit: (id, patch) => call('todos:edit', id, patch),
      assign: (id, assignee, folder) => call('todos:assign', id, assignee, folder),
      answer: (id, answers) => call('todos:answer', id, answers),
      reply: (id, text) => call('todos:reply', id, text),
      move: (id, status) => call('todos:move', id, status),
      setFolder: (id, folder) => call('todos:setFolder', id, folder),
      setPriority: (id, priority) => call('todos:setPriority', id, priority),
      setParent: (id, parentId) => call('todos:setParent', id, parentId),
      setNightAttempts: (id, agents, folder) => call('todos:setNightAttempts', id, agents, folder),
      comment: (id, text, replyTo, files) => call('todos:comment', id, text, replyTo ?? null, files ?? []),
      editComment: (id, commentId, text) => call('todos:editComment', id, commentId, text),
      deleteComment: (id, commentId) => call('todos:deleteComment', id, commentId),
      onChanged: (cb) => rpc.on('todos:changed', (p: { rev: number }) => cb(p.rev)),
      assignees: () => call('todos:assignees')
    },
    github: {
      state: () => call('github:state'),
      draftPr: (chatId) => call('github:draftPr', chatId),
      createPr: (chatId, input) => call('github:createPr', chatId, input),
      refreshPr: (chatId) => call('github:refreshPr', chatId),
      sendCheck: (chatId, name) => call('github:sendCheck', chatId, name)
    },
    proof: {
      setRecord: (todoId, on) => call('proof:setRecord', todoId, on),
      record: (todoId) => call('proof:record', todoId),
      canRecord: (todoId) => call('proof:canRecord', todoId),
      sendBack: (todoId, proofId, atMs, text) => call('proof:sendBack', todoId, proofId, atMs, text)
    },
    attempts: {
      start: (todoId, picks, folder) => call('attempts:start', todoId, picks, folder ?? null),
      keep: (todoId, chatId) => call('attempts:keep', todoId, chatId),
      cancel: (todoId) => call('attempts:cancel', todoId)
    },
    nightShift: {
      get: () => call('nightShift:get'),
      save: (s) => call('nightShift:save', s),
      startNow: () => call('nightShift:startNow'),
      stop: () => call('nightShift:stop'),
      allowMore: () => call('nightShift:allowMore'),
      retry: (todoId) => call('nightShift:retry', todoId),
      onChanged: (cb) => rpc.on('nightShift:changed', () => cb())
    },
    dispatch: {
      list: (chatId) => call('dispatch:list', chatId),
      get: (chatId, id, from) => call('dispatch:get', chatId, id, from ?? null),
      onChanged: (cb) => rpc.on('dispatch:changed', (p: { chatId: string }) => cb(p.chatId))
    },
    lineage: {
      files: (chatId) => call('lineage:files', chatId),
      file: (chatId, path) => call('lineage:file', chatId, path)
    },
    xray: {
      get: (chatId, itemId) => call('xray:get', chatId, itemId)
    },
    previews: {
      list: (a) => call('previews:list', a),
      enter: (a) => call('previews:enter', a),
      makePublic: (a) => call('previews:makePublic', a),
      revoke: (a) => call('previews:revoke', a),
      qr: (a) => call('previews:qr', a),
      onChanged: (cb) => rpc.on('previews:changed', cb)
    },
    processes: {
      list: (chatId) => call('processes:list', chatId),
      logs: (chatId, id, from) => call('processes:logs', chatId, id, from ?? null),
      stop: (chatId, id) => call('processes:stop', chatId, id),
      restart: (chatId, id) => call('processes:restart', chatId, id),
      forget: (chatId, id) => call('processes:forget', chatId, id),
      run: (chatId, messageId, command) => call('processes:run', chatId, messageId, command),
      counts: () => call('processes:counts'),
      onChanged: (cb) => rpc.on('processes:changed', (p: { chatId: string; running: number }) => cb(p)),
      onOutput: (cb) => rpc.on('processes:output', (p: { chatId: string; id: string; to: number }) => cb(p))
    },
    terminals: {
      availability: () => call('terminal:availability'),
      setEnabled: (on) => call('terminal:setEnabled', on),
      list: (chatId) => call('terminal:list', chatId),
      counts: () => call('terminal:counts'),
      open: (chatId, cols, rows) => call('terminal:open', chatId, cols, rows),
      run: (chatId, messageId, command, cols, rows) => call('terminal:run', chatId, messageId, command, cols, rows),
      attach: (id) => call('terminal:attach', id),
      detach: (id) => call('terminal:detach', id),
      input: (id, data) => call('terminal:input', id, data),
      resize: (id, cols, rows) => call('terminal:resize', id, cols, rows),
      close: (id) => call('terminal:close', id),
      onOutput: (cb) => rpc.on('terminal:output', (p: { id: string; data: string }) => cb(p)),
      onReattach: (cb) => rpc.on('terminal:reattach', (p: { id: string }) => cb(p)),
      onChanged: (cb) => rpc.on('terminal:changed', (p: { chatId: string; info: TerminalInfo }) => cb(p))
    },
    picks: {
      list: (chatId) => call('picks:list', chatId),
      reshoot: (chatId, pickId) => call('picks:reshoot', chatId, pickId),
      replace: (chatId, pickId, newPickId) => call('picks:replace', chatId, pickId, newPickId),
      onChanged: (cb) => rpc.on('picks:changed', (p: { chatId: string }) => cb(p))
    },
    usage: {
      query: (q) => call('usage:query', q),
      caps: () => call('usage:caps'),
      allowMore: (agent) => call('usage:allowMore', agent),
      onChanged: (cb) => rpc.on('usage:changed', (p: { chatId: string | null }) => cb(p.chatId))
    },
    wrapped: {
      get: (period, timeZone) => call('wrapped:get', period, timeZone)
    },
    notify: {
      status: (deviceId) => call('notify:status', deviceId),
      enable: (deviceId, o) => call('notify:enable', deviceId, o),
      refresh: (deviceId, subscription) => call('notify:refresh', deviceId, subscription),
      disable: (deviceId) => call('notify:disable', deviceId),
      remove: (deviceId) => call('notify:remove', deviceId),
      setPrefs: (deviceId, t) => call('notify:setPrefs', deviceId, t),
      quietHours: () => call('notify:quietHours'),
      setQuietHours: (s) => call('notify:setQuietHours', s),
      setFollowsQuiet: (deviceId, on) => call('notify:setFollowsQuiet', deviceId, on),
      test: (deviceId) => call('notify:test', deviceId),
      presence: (deviceId, chatId, looking, inputAgoMs, openedAgoMs, asDevice) =>
        call('notify:presence', deviceId, chatId, looking, inputAgoMs, openedAgoMs, asDevice),
      state: () => call('notify:state'),
      onShow: (cb) => rpc.on('notify:show', (p: NotifyPayload) => cb(p)),
      onClear: (cb) => rpc.on('notify:clear', (p: NotifyClear) => cb(p))
    },
    liveVoice: {
      status: () => call('liveVoice:status'),
      start: (opts) => call('liveVoice:start', opts ?? {}),
      stop: () => call('liveVoice:stop'),
      setMuted: (muted) => call('liveVoice:setMuted', muted),
      setVoiceMuted: (muted) => call('liveVoice:setVoiceMuted', muted),
      setMode: (mode) => call('liveVoice:setMode', mode),
      setAgent: (agent) => call('liveVoice:setAgent', agent),
      newChat: () => call('liveVoice:newChat'),
      getSettings: () => call('liveVoice:getSettings'),
      saveSettings: (patch, restart) => call('liveVoice:saveSettings', patch, restart === true),
      getBrain: () => call('liveVoice:getBrain'),
      saveBrain: (patch) => call('liveVoice:saveBrain', patch),
      checkRuntime: () => call('liveVoice:checkRuntime'),
      installLocal: () => call('liveVoice:installLocal'),
      startOllama: () => call('liveVoice:startOllama'),
      stopOllama: () => call('liveVoice:stopOllama'),
      unloadOllamaModel: (model) => call('liveVoice:unloadOllamaModel', model),
      pullOllamaModel: (model) => call('liveVoice:pullOllamaModel', model),
      onState: (cb) => rpc.on('liveVoice:state', cb)
    },
    session: {
      mode: () => call('app:mode'),
      signOut: () => logout('/api/logout'),
      signOutEverywhere: () => logout('/api/logout-all')
    },
    connection: {
      onStatus: (cb) => {
        const off = rpc.onStatus(cb)
        cb(rpc.status()) // a late subscriber learns the current state
        return off
      }
    },
    desktop: o.desktop
  }
}
