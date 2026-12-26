import { describe, expect, it } from 'vitest'
import { DEFAULT_LIVE_VOICE_SETTINGS, storedBrainEngine } from '@zumibot/shared/liveVoice'

describe('storedBrainEngine', () => {
  it('keeps a known brain engine and its model', () => {
    expect(storedBrainEngine('codex', undefined)).toEqual({ engine: 'codex', resetModel: false })
    expect(storedBrainEngine('agy', 'ollama')).toEqual({ engine: 'agy', resetModel: false })
  })
  it('reads the old Ollama brain as the default and resets its model', () => {
    expect(storedBrainEngine('ollama', undefined)).toEqual({ engine: DEFAULT_LIVE_VOICE_SETTINGS.brainEngine, resetModel: true })
    expect(storedBrainEngine(undefined, 'ollama')).toEqual({ engine: DEFAULT_LIVE_VOICE_SETTINGS.brainEngine, resetModel: true })
  })
  it('reads anything else as the default, keeping the model', () => {
    expect(storedBrainEngine('local', undefined)).toEqual({ engine: 'claude', resetModel: false })
    expect(storedBrainEngine(undefined, undefined)).toEqual({ engine: 'claude', resetModel: false })
  })
})
