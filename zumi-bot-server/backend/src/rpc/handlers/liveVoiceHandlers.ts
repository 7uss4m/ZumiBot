import {
  DEFAULT_LIVE_VOICE_SETTINGS,
  INITIAL_LIVE_VOICE_STATE,
  type LiveVoiceBrainFiles,
  type LiveVoiceMode,
  type LiveVoiceSettingsPatch
} from '@zumibot/shared/liveVoice'
import type { AreaHandlers, HandlerDeps } from './deps'

function parseMode(raw: unknown): LiveVoiceMode | undefined {
  if (raw === undefined) return undefined
  if (raw === 'live' || raw === 'wake') return raw
  throw new Error('mode must be "live" or "wake"')
}

export function createLiveVoiceHandlers(d: HandlerDeps): AreaHandlers {
  const svc = d.liveVoice
  return {
    'liveVoice:status': () => (svc ? svc.status() : { ...INITIAL_LIVE_VOICE_STATE }),
    'liveVoice:start': (rawOpts: unknown) => {
      if (!svc) return { ...INITIAL_LIVE_VOICE_STATE }
      const opts = rawOpts && typeof rawOpts === 'object' ? (rawOpts as Record<string, unknown>) : {}
      const agent = typeof opts['agent'] === 'string' ? opts['agent'] : undefined
      const mode = parseMode(opts['mode'])
      return svc.start({ agent, mode })
    },
    'liveVoice:stop': () => (svc ? svc.stop() : { ...INITIAL_LIVE_VOICE_STATE }),
    'liveVoice:setMuted': (muted: unknown) => {
      if (typeof muted !== 'boolean') throw new Error('muted must be a boolean')
      return svc ? svc.setMuted(muted) : { ...INITIAL_LIVE_VOICE_STATE }
    },
    'liveVoice:setVoiceMuted': (muted: unknown) => {
      if (typeof muted !== 'boolean') throw new Error('muted must be a boolean')
      return svc ? svc.setVoiceMuted(muted) : { ...INITIAL_LIVE_VOICE_STATE }
    },
    'liveVoice:setMode': (mode: unknown) => {
      const m = parseMode(mode)
      if (!m) throw new Error('mode must be "live" or "wake"')
      return svc ? svc.setMode(m) : { ...INITIAL_LIVE_VOICE_STATE }
    },
    'liveVoice:setAgent': (agent: unknown) => {
      if (typeof agent !== 'string' || !agent.trim()) throw new Error('agent must be a non-empty string')
      return svc ? svc.setAgent(agent) : { ...INITIAL_LIVE_VOICE_STATE }
    },
    'liveVoice:newChat': () => (svc ? svc.newChat() : { ...INITIAL_LIVE_VOICE_STATE }),
    'liveVoice:getSettings': () => (svc ? svc.getSettings() : { ...DEFAULT_LIVE_VOICE_SETTINGS }),
    'liveVoice:saveSettings': (rawPatch: unknown, restart: unknown) => {
      if (!svc) return { ...DEFAULT_LIVE_VOICE_SETTINGS }
      const patch = rawPatch && typeof rawPatch === 'object' ? (rawPatch as LiveVoiceSettingsPatch) : {}
      return svc.saveSettings(patch, restart === true)
    },
    'liveVoice:getBrain': () => (svc ? svc.getBrain() : { persona: '', context: '' }),
    'liveVoice:saveBrain': (rawPatch: unknown) => {
      if (!svc) return { persona: '', context: '' }
      const patch = rawPatch && typeof rawPatch === 'object' ? (rawPatch as Partial<LiveVoiceBrainFiles>) : {}
      return svc.saveBrain(patch)
    },
    'liveVoice:checkRuntime': () => svc?.checkRuntime(),
    'liveVoice:installLocal': () => svc?.installLocal(),
    'liveVoice:startOllama': () => svc?.startOllama(),
    'liveVoice:stopOllama': () => svc?.stopOllama(),
    'liveVoice:unloadOllamaModel': (model: unknown) => {
      if (typeof model !== 'string' || !model.trim()) throw new Error('model must be a non-empty string')
      return svc?.unloadOllamaModel(model.trim())
    },
    'liveVoice:pullOllamaModel': (model: unknown) => {
      if (typeof model !== 'string' || !model.trim()) throw new Error('model must be a non-empty string')
      return svc?.pullOllamaModel(model.trim())
    }
  }
}
