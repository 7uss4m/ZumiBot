import { randomBytes } from 'node:crypto'
import { resolve } from 'node:path'
import { CHAT_PREFIX } from '@zumibot/shared/appPaths'
import type { ChannelPlatform } from '@zumibot/shared/channels'
import { splitTodo } from '@zumibot/shared/todos'
import type { ChatMeta, ChatPush } from '@zumibot/shared/types'
import type { VoiceFormat } from '@zumibot/shared/voice'
import type { AgentStore } from '../core/agents/agentStore'
import { agentFolder } from '../core/agents/agentFolder'
import type { AttachmentStore } from '../core/attachments/attachmentStore'
import { runAsk } from '../core/channels/askRewrite'
import { scrubOutbound } from '../core/channels/channelScrub'
import { ChannelService } from '../core/channels/channelService'
import { ChannelStateStore } from '../core/channels/channelState'
import type { ChannelStore } from '../core/channels/channelStore'
import type { ChannelTokens } from '../core/channels/channelTokens'
import { SlackAdapter } from '../core/channels/slackAdapter'
import { createSlackApi, isAuthError } from '../core/channels/slackApi'
import { TelegramAdapter } from '../core/channels/telegramAdapter'
import { TelegramError, createTelegramApi, testChannelOrigin } from '../core/channels/telegramApi'
import type { ChatService } from '../core/chat/chatService'
import type { CommandResolver } from '../core/chat/commandResolver'
import type { TaskQueue } from '../core/chat/taskQueue'
import type { SnapshotStore } from '../core/files/snapshotStore'
import { isInside } from '../core/fsutil'
import type { NotifyTarget } from '../core/notify/notifyService'
import type { ChatStore } from '../core/store/chatStore'
import type { ReminderService } from '../core/reminders/reminderService'
import type { SettingsStore } from '../core/store/settingsStore'
import type { TodoService } from '../core/todos/todoService'
import type { RunCost } from '../core/usage/runCost'
import type { UsageService } from '../core/usage/usageService'
import type { VaultStore } from '../core/vault/vaultStore'
import { cleanTranscript, type Cleaner } from '../core/voice/cleaner'
import type { VoiceStore } from '../core/voice/voiceStore'
import type { createTranscriber } from '../core/voice/transcriber'
import { devEnv } from '../devEnv'
import type { createHandlers } from '../rpc/handlers'
import type { ClaudeLocator, RunEnv } from './engines'
import type { WiringContext } from './context'

export interface ChannelsNeeds {
  agents: Pick<AgentStore, 'list'>
  chats: ChatStore
  settings: Pick<SettingsStore, 'get' | 'timeZone'>
  reminders: Pick<ReminderService, 'get' | 'list' | 'add' | 'snooze' | 'done' | 'cancel'>
  channelStore: ChannelStore
  channelTokens: ChannelTokens
  tasks: TaskQueue
  chatService: Pick<ChatService, 'isPending'>
  todos: Pick<TodoService, 'card'>
  files: AttachmentStore
  snapshots: SnapshotStore
  vault: Pick<VaultStore, 'secrets'>
  voiceStore: VoiceStore
  transcriber: ReturnType<typeof createTranscriber>
  cleaner: Cleaner
  // The Slack ask-from-thread rewrite is one claude call, costed like the moderator's.
  claude: Pick<ClaudeLocator, 'locate'>
  runEnv: RunEnv
  usage: Pick<UsageService, 'recordModerator'>
  commands: Pick<CommandResolver, 'forSend'>
  isDir(p: string): Promise<boolean>
  push(p: ChatPush): void
  // Late: a channel's commands and card answers go through the same handlers as a tab's, and those are built after it.
  handlers: () => ReturnType<typeof createHandlers>
  // Fill the notify area's slots: chat changes stream back to channels, and notifications reach them.
  setChannelPush(fn: (p: ChatPush) => void): void
  setNotifyTargets(t: NotifyTarget[]): void
}

/**
 * Channels (docs/architecture/channels.md): Telegram and Slack, other places to talk to the same agents, one service per
 * platform. Their sends go through the same queue as chats:send, and their commands and card answers through the same
 * handlers, so a channel never widens what an agent may do.
 */
export function wireChannels(ctx: Pick<WiringContext, 'config' | 'dataDir' | 'home' | 'keyDir' | 'broadcast'>, needs: ChannelsNeeds) {
  const { config, dataDir, home, keyDir } = ctx
  const {
    agents,
    chats,
    settings,
    reminders,
    channelStore,
    channelTokens,
    tasks,
    chatService,
    todos,
    files,
    snapshots,
    vault,
    voiceStore,
    transcriber,
    cleaner,
    claude,
    runEnv,
    usage,
    commands,
    isDir,
    push,
    handlers,
    setChannelPush,
    setNotifyTargets
  } = needs
  const telegramOrigin = testChannelOrigin(devEnv('ZUMIBOT_TEST_TELEGRAM_URL')) ?? undefined
  const slackOrigin = testChannelOrigin(devEnv('ZUMIBOT_TEST_SLACK_URL')) ?? undefined
  const inside = (dir: string, p: string): boolean => isInside(dir, p)
  const channelState = new ChannelStateStore(dataDir)
  const sleepUnref = (ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref())
  const audioFormat = (mime: string): VoiceFormat =>
    mime.includes('webm') ? 'webm' : mime.includes('mp4') || mime.includes('m4a') || mime.includes('aac') ? 'm4a' : 'ogg'
  const platformDeps = (platform: ChannelPlatform) =>
    platform === 'telegram'
      ? {
          adapterFor: (t: { token: string }) =>
            new TelegramAdapter({
              api: createTelegramApi({ token: t.token, origin: telegramOrigin }),
              sleep: sleepUnref,
              now: () => Date.now(),
              log: (line: string) => console.error(line)
            }),
          checkToken: async (t: { token: string }): Promise<'ok' | 'refused' | 'unreachable'> => {
            try {
              await createTelegramApi({ token: t.token, origin: telegramOrigin }).call('getMe', {}, { timeoutMs: 15_000 })
              return 'ok'
            } catch (err) {
              return err instanceof TelegramError && (err.code === 401 || err.code === 404) ? 'refused' : 'unreachable'
            }
          }
        }
      : {
          adapterFor: (t: { token: string; appToken?: string }) =>
            new SlackAdapter({
              api: createSlackApi({ botToken: t.token, appToken: t.appToken ?? '', origin: slackOrigin }),
              sleep: sleepUnref,
              now: () => Date.now(),
              log: (line: string) => console.error(line)
            }),
          // Both tokens: auth.test with the bot token, apps.connections.open with the app token (the socket it opens is left unused).
          checkToken: async (t: { token: string; appToken?: string }): Promise<'ok' | 'refused' | 'unreachable'> => {
            const api = createSlackApi({ botToken: t.token, appToken: t.appToken ?? '', origin: slackOrigin })
            try {
              await api.call('auth.test', {}, { timeoutMs: 15_000 })
              await api.call('apps.connections.open', {}, { token: 'app', timeoutMs: 15_000 })
              return 'ok'
            } catch (err) {
              return isAuthError(err) ? 'refused' : 'unreachable'
            }
          }
        }
  const makeChannel = (platform: ChannelPlatform) =>
    new ChannelService({
      platform,
      store: channelStore,
      tokens: channelTokens,
      state: channelState.view(platform),
      ...platformDeps(platform),
      agents: () => agents.list(),
      chats,
      createChat: async (agent) => {
        // Never Zumi Bot (the service refuses it), so never its fixed folder: the agent's default or last folder, else home.
        const cwd = (await agentFolder(agent, await agents.list(), (await settings.get()).lastFolderByAgent[agent], isDir)) ?? home
        return (await handlers()['chats:create'](agent, cwd)) as ChatMeta
      },
      submit: (chatId, text, staged, messageId, committed, extra) =>
        tasks.submit(chatId, text, staged, undefined, messageId, extra?.command, extra?.todo, 'user', undefined, {
          once: true,
          committed
        }),
      ask: async (input, signal) => {
        const bin = await claude.locate()
        if (!bin) return { answer: null, charge() {} }
        await runEnv.ready()
        let spent: { cost: RunCost; id: string | null } | null = null
        const answer = await runAsk({
          source: 'open', // Slack thread material, not stored chat text.
          bin,
          cwd: home,
          env: runEnv.env(),
          input,
          signal,
          onCost: (cost, id) => {
            spent = { cost, id }
          }
        })
        let charged = false
        return {
          answer,
          // Once, and only when a chat exists: a refused ask records nothing.
          charge: (chatId) => {
            if (!spent || charged) return
            charged = true
            usage.recordModerator(chatId, spent.cost, spent.id, Date.now())
          }
        }
      },
      // As a `/later` send resolves its text (wiring/chatQueue.ts), so the rewritten message runs a leading /command.
      resolveSend: async (chatId, text) => {
        const { todo, rest } = splitTodo(text)
        const command = await commands.forSend(chatId, rest)
        return { command, todo: todo || command?.todos === true ? true : undefined }
      },
      stop: (id) => handlers()['chats:stop'](id),
      answer: (chatId, requestId, decision, agent) => handlers()['chats:answer'](chatId, requestId, decision, agent),
      answerQuestions: (chatId, requestId, answers, agent) => handlers()['chats:answerQuestions'](chatId, requestId, answers, agent),
      answerPlan: (chatId, requestId, approve, feedback, agent) =>
        handlers()['chats:answerPlan'](chatId, requestId, approve, feedback, agent),
      pending: (chatId, requestId, agent) => chatService.isPending(chatId, requestId, agent),
      pause: (id) => handlers()['chats:pause'](id),
      resume: (id) => handlers()['chats:resume'](id),
      cards: {
        card: (id) => todos.card(id).catch(() => null),
        // Approve is only Done: nothing is merged from a channel.
        approve: (id) => handlers()['todos:move'](id, 'done') as Promise<void>,
        retry: (id) => handlers()['nightShift:retry'](id) as Promise<void>,
        reply: (id, text) => handlers()['todos:reply'](id, text) as Promise<void>
      },
      reminders,
      timeZone: async () => (await settings.timeZone()) ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      appUrl: (path) => (config.mode === 'vps' && config.origin ? `${config.origin}${path}` : null),
      stage: (name, bytes) => files.stageBytes(name, bytes),
      discard: (id) => files.discard(id),
      transcribe: async (bytes, mime) => {
        if (!(await voiceStore.status()).on) return 'off'
        const out = await transcriber.transcribe(Buffer.from(bytes), audioFormat(mime), 'auto')
        if (!out.ok) return out.error === 'off' ? 'off' : null
        return cleanTranscript(out.text, { switches: await voiceStore.clean(), mode: 'full', cleaner })
      },
      snapshot: (chatId, id) => snapshots.read(chatId, id),
      forbidden: (p) => inside(resolve(dataDir), p) || inside(keyDir, p),
      scrub: (text) => scrubOutbound(text, vault.secrets()),
      pushMeta: (meta) => push({ chatId: meta.id, kind: 'meta', meta }),
      changed: () => ctx.broadcast({ event: 'channels:changed', payload: null }),
      chatUrl: (id) => (config.mode === 'vps' && config.origin ? `${config.origin}${CHAT_PREFIX}${encodeURIComponent(id)}` : null),
      random: (n) => randomBytes(n),
      now: () => Date.now(),
      log: (line) => console.error(line)
    })
  const channels: Record<ChannelPlatform, ChannelService> = { telegram: makeChannel('telegram'), slack: makeChannel('slack') }
  setChannelPush((p) => {
    channels.telegram.chatPush(p)
    channels.slack.chatPush(p)
  })
  setNotifyTargets([channels.telegram.notifyTarget(), channels.slack.notifyTarget()])
  return { channels }
}
