import type { ChannelService } from '../../core/channels/channelService'
import { CHANNEL_PLATFORMS, isChannelPlatform, tokenShapeOk, type ChannelPlatform } from '@zumibot/shared/channels'
import { isChannelToggles } from '@zumibot/shared/notify'
import { bool, str, strings } from '../args'
import type { AreaHandlers, HandlerDeps } from './deps'

export type ChannelsHandlerDeps = Pick<HandlerDeps, 'channels'>

function channelPlatform(v: unknown): ChannelPlatform {
  if (!isChannelPlatform(v)) throw new TypeError('platform must be a known channel')
  return v
}

// Never echoed: a refusal names the setting only. Slack takes two: the bot token and the app-level token.
function botToken(platform: ChannelPlatform, v: unknown, app: unknown): { token: string; appToken?: string } {
  const token = typeof v === 'string' ? v.trim() : null
  const appToken = app === undefined || app === null ? undefined : typeof app === 'string' ? app.trim() : null
  if (
    token === null ||
    appToken === null ||
    token.length > 300 ||
    (appToken?.length ?? 0) > 300 ||
    !tokenShapeOk(platform, token, appToken)
  ) {
    throw new TypeError(
      `That doesn't look like ${platform === 'slack' ? 'a Slack bot token (xoxb-…) and app token (xapp-…)' : 'a Telegram bot token'}.`
    )
  }
  return { token, ...(appToken !== undefined ? { appToken } : {}) }
}

/** The channels:* RPC methods: Telegram and Slack channels. */
export function createChannelsHandlers(d: ChannelsHandlerDeps): AreaHandlers {
  const needChannels = (p: ChannelPlatform): ChannelService => {
    if (!d.channels) throw new Error('Channels are not available on this server')
    return d.channels.services[p]
  }
  return {
    // Channels: only the user, from Settings, pairs, unpairs or flips switches; no agent tool reaches these.
    // Arguments are checked before anything else, the service's presence included.
    'channels:status': async () => (d.channels ? Promise.all(CHANNEL_PLATFORMS.map((p) => d.channels!.services[p].statusOf())) : []),
    'channels:setToken': async (platform, token, appToken) => {
      const p = channelPlatform(platform)
      const t = botToken(p, token, appToken)
      await needChannels(p).setToken(t)
    },
    'channels:removeToken': async (platform) => {
      const p = channelPlatform(platform)
      await needChannels(p).removeToken()
    },
    'channels:setRun': async (platform, on) => {
      const p = channelPlatform(platform)
      const v = bool(on, 'on')
      await needChannels(p).setRun(v)
    },
    'channels:setSharedCards': async (platform, on) => {
      const p = channelPlatform(platform)
      const v = bool(on, 'on')
      if (p !== 'slack') throw new TypeError('only Slack has shared channels')
      await needChannels(p).setSharedCards(v)
    },
    'channels:setNotify': async (platform, toggles) => {
      const p = channelPlatform(platform)
      if (!isChannelToggles(toggles))
        throw new TypeError('toggles must name waiting, replied, error, routineFailed, nightShift, reminders and workflow, each a boolean')
      await needChannels(p).setNotify(toggles)
    },
    'channels:setQuietHours': async (platform, on) => {
      const p = channelPlatform(platform)
      const v = bool(on, 'on')
      await needChannels(p).setQuietHours(v)
    },
    'channels:pairStart': async (platform) => {
      const p = channelPlatform(platform)
      return needChannels(p).pairStart()
    },
    'channels:pairCancel': async (platform) => {
      const p = channelPlatform(platform)
      needChannels(p).pairCancel()
    },
    'channels:unpair': async (platform) => {
      const p = channelPlatform(platform)
      await needChannels(p).unpair()
    },
    'channels:setAgents': async (platform, names) => {
      const p = channelPlatform(platform)
      const list = strings(names, 'names')
      if (list.length > 200) throw new TypeError('names must hold at most 200 agents')
      await needChannels(p).setAgents(list)
    },
    'channels:link': async (chatId, platform) => {
      const id = str(chatId, 'chatId')
      const p = channelPlatform(platform)
      await needChannels(p).link(id)
    },
    // Every platform lets go of the chat: its mark is one, whichever linked it last.
    'channels:unlink': async (chatId) => {
      const id = str(chatId, 'chatId')
      for (const p of CHANNEL_PLATFORMS) await needChannels(p).unlink(id)
    }
  }
}
