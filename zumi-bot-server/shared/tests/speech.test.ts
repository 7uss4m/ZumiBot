import { describe, expect, it } from 'vitest'
import { capSpeech, speechText } from '../src/speech'
import { DEFAULT_SPEECH, parseSpeechPatch, SPEECH_MAX_CHARS } from '../src/voice'

describe('speechText', () => {
  it('drops markdown marks and keeps the words', () => {
    expect(speechText('# Title\n\nThis is **bold**, _soft_ and `code`.\n\n> quoted')).toBe(
      'Title\n\nThis is bold, soft and code.\n\nquoted'
    )
  })

  it('skips fenced code, closed or not', () => {
    expect(speechText('Before.\n\n```ts\nconst a = 1\n```\n\nAfter.')).toBe('Before.\n\nAfter.')
    expect(speechText('Before.\n~~~\nopen fence')).toBe('Before.')
  })

  it('keeps link and image text, drops bare urls', () => {
    expect(speechText('See [the docs](https://x.y/z) and ![a chart](c.png) at https://example.com/page.')).toBe(
      'See the docs and a chart at.'
    )
  })

  it('reads list items and task boxes without their marks', () => {
    expect(speechText('- one\n* two\n1. three\n- [x] done')).toBe('one\ntwo\nthree\ndone')
  })

  it('reads table rows as lists and drops the rule', () => {
    expect(speechText('| Name | Age |\n|---|:--:|\n| Sara | 30 |')).toBe('Name, Age.\nSara, 30.')
  })

  it('drops html tags, rules and display math', () => {
    expect(speechText('a <b>b</b>\n\n---\n\n$$x^2$$ c')).toBe('a b\n\nc')
  })

  it('keeps Arabic as it is', () => {
    expect(speechText('**مرحبا** بك')).toBe('مرحبا بك')
  })

  it('keeps snake_case and math-free asterisks', () => {
    expect(speechText('set file_name to 2*3')).toBe('set file_name to 2*3')
  })
})

describe('capSpeech', () => {
  it('leaves short text alone', () => {
    expect(capSpeech('Hello.')).toEqual({ text: 'Hello.', cut: false })
  })

  it('cuts at the last sentence end in the second half', () => {
    expect(capSpeech('One two. Three four five six', 20)).toEqual({ text: 'One two. Three four', cut: true })
    expect(capSpeech('Aaaa aaaa aaa. Bbb ccc ddd', 20)).toEqual({ text: 'Aaaa aaaa aaa.', cut: true })
  })

  it('cuts hard when there is no space', () => {
    expect(capSpeech('x'.repeat(30), 10)).toEqual({ text: 'x'.repeat(10), cut: true })
  })

  it('defaults to the route cap', () => {
    expect(capSpeech('word '.repeat(SPEECH_MAX_CHARS)).text.length).toBeLessThanOrEqual(SPEECH_MAX_CHARS)
  })
})

describe('parseSpeechPatch', () => {
  it('takes known values', () => {
    expect(parseSpeechPatch({ enabled: false, voice: 'sarah', model: 'elevenlabs/eleven-multilingual-v2', speed: 1.1 })).toEqual({
      enabled: false,
      voice: 'sarah',
      model: 'elevenlabs/eleven-multilingual-v2',
      speed: 1.1
    })
    expect(parseSpeechPatch({})).toEqual({})
    expect(DEFAULT_SPEECH.voice).toBe('george')
  })

  it('refuses anything else', () => {
    for (const bad of [
      null,
      [],
      { voice: 'nobody' },
      { model: 'openai/tts-1' },
      { speed: 2 },
      { speed: '1' },
      { enabled: 1 },
      { other: true }
    ])
      expect(parseSpeechPatch(bad)).toBeNull()
  })
})
