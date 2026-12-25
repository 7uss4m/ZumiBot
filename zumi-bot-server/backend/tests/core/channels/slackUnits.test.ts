import { afterEach, describe, expect, it } from 'vitest'
import { SlackAdapter, blocksOf, slackMessageOf, slackPlain, slackPressOf, threadEventsOf } from '../../../src/core/channels/slackAdapter'
import { SlackError, createSlackApi } from '../../../src/core/channels/slackApi'
import { FAKE_APP_TOKEN, FAKE_BOT_TOKEN, startFakeSlack, type FakeSlack } from '../../fixtures/fake-slack.mjs'

const BOT = 'U0BOT'

describe('slackMessageOf', () => {
  it('reads a DM, its thread reply target, files and a voice clip', () => {
    const m = slackMessageOf(
      {
        type: 'message',
        channel: 'D1',
        channel_type: 'im',
        user: 'U1',
        text: 'hi &amp; &lt;b&gt;',
        ts: '2.0',
        thread_ts: '1.0',
        files: [{ name: '../x.txt', mimetype: 'text/plain', size: 3, url_private_download: 'https://files.slack.com/a' }]
      },
      'Ev1',
      'T1',
      BOT
    )!
    expect(m).toMatchObject({
      updateId: 'Ev1',
      ts: '2.0',
      conv: 'D1',
      direct: true,
      mentioned: false,
      text: 'hi & <b>',
      replyTo: '1.0',
      from: { id: 'T1:U1' }
    })
    expect(m.files[0].name).toBe('.._x.txt')
    const v = slackMessageOf(
      {
        type: 'message',
        subtype: 'file_share',
        channel: 'D1',
        channel_type: 'im',
        user: 'U1',
        text: '',
        ts: '3.0',
        files: [{ subtype: 'slack_audio', mimetype: 'audio/webm', url_private_download: 'https://files.slack.com/v' }]
      },
      'Ev2',
      'T1',
      BOT
    )!
    expect(v.voice?.mime).toBe('audio/webm')
    expect(v.files).toEqual([])
  })

  it('makes each channel thread its own conversation and strips the mention', () => {
    const top = slackMessageOf(
      { type: 'message', channel: 'C1', channel_type: 'channel', user: 'U1', text: `<@${BOT}> !new a`, ts: '5.0' },
      'Ev3',
      'T1',
      BOT
    )!
    expect(top).toMatchObject({ conv: 'C1/5.0', ts: '5.0', direct: false, mentioned: true, text: '!new a', replyTo: null })
    const inThread = slackMessageOf(
      { type: 'message', channel: 'C1', channel_type: 'channel', user: 'U1', text: 'more', ts: '6.0', thread_ts: '5.0' },
      'Ev4',
      'T1',
      BOT
    )!
    expect(inThread).toMatchObject({ conv: 'C1/5.0', ts: '6.0', mentioned: false, replyTo: null })
  })

  it('marks a channel message that names someone other than the bot', () => {
    const of = (text: string, channel_type = 'channel') =>
      slackMessageOf(
        { type: 'message', channel: channel_type === 'im' ? 'D1' : 'C1', channel_type, user: 'U1', text, ts: '7.0' },
        'e',
        'T1',
        BOT
      )!.othersMentioned
    expect(of('<@U0SAM> please work on this bug')).toBe(true)
    expect(of('<@U0SAM|sam> look')).toBe(true)
    expect(of('<!subteam^S1> look')).toBe(true)
    expect(of('<!here> look')).toBe(true)
    expect(of(`<@${BOT}> do it`)).toBe(false)
    expect(of('plain text')).toBe(false)
    expect(of('<@U0SAM> hi', 'im')).toBe(false)
  })

  it('drops bots, its own messages, edits and joins', () => {
    const base = { type: 'message', channel: 'C1', channel_type: 'channel', text: 'x', ts: '1.0' }
    expect(slackMessageOf({ ...base, user: 'U2', bot_id: 'B1' }, 'e', 'T1', BOT)).toBeNull()
    expect(slackMessageOf({ ...base, user: BOT }, 'e', 'T1', BOT)).toBeNull()
    expect(slackMessageOf({ ...base, user: 'U2', subtype: 'message_changed' }, 'e', 'T1', BOT)).toBeNull()
    expect(slackMessageOf({ ...base, user: 'U2', subtype: 'channel_join' }, 'e', 'T1', BOT)).toBeNull()
  })
})

describe('slackPressOf and blocks', () => {
  it('reads a press in a DM and in a channel thread', () => {
    const dm = slackPressOf(
      {
        type: 'block_actions',
        user: { id: 'U1', team_id: 'T1' },
        channel: { id: 'D1' },
        message: { ts: '9.0' },
        actions: [{ value: 'tok' }]
      },
      'env'
    )!
    expect(dm).toMatchObject({ conv: 'D1', direct: true, msg: '9.0', token: 'tok', from: { id: 'T1:U1' } })
    const ch = slackPressOf(
      {
        type: 'block_actions',
        user: { id: 'U2', team_id: 'T1' },
        channel: { id: 'C1' },
        message: { ts: '9.0', thread_ts: '5.0' },
        actions: [{ value: 'tok' }]
      },
      'env'
    )!
    expect(ch).toMatchObject({ conv: 'C1/5.0', direct: false })
    expect(slackPressOf({ type: 'view_submission' }, 'env')).toBeNull()
  })

  it('carries only the opaque token as each button value', () => {
    const b = blocksOf('text', [
      [
        { label: 'Allow once', token: 'abc' },
        { label: 'x'.repeat(100), token: 'def' }
      ]
    ]) as { type: string; elements?: { value: string; text: { text: string } }[] }[]
    expect(b[0]).toEqual({ type: 'section', text: { type: 'mrkdwn', text: 'text' } })
    expect(b[1].elements!.map((e) => e.value)).toEqual(['abc', 'def'])
    expect(b[1].elements![1].text.text).toHaveLength(75)
  })
})

describe('Slack API client', () => {
  const BOT_T = 'xoxb-111-222-SECRETBOT'
  const APP_T = 'xapp-1-A1-333-SECRETAPP'

  it('sends the token only in the header and never in an error', async () => {
    let seen: Headers | null = null
    const api = createSlackApi({
      botToken: BOT_T,
      appToken: APP_T,
      fetch: async (_u, init) => {
        seen = new Headers(init?.headers)
        return new Response(JSON.stringify({ ok: false, error: 'invalid_auth' }))
      }
    })
    const err = (await api.call('auth.test').catch((e: unknown) => e)) as SlackError
    expect(seen!.get('authorization')).toBe(`Bearer ${BOT_T}`)
    expect(err.error).toBe('invalid_auth')
    expect(JSON.stringify({ m: err.message, s: err.stack })).not.toMatch(/SECRET/)
    const net = (await createSlackApi({
      botToken: BOT_T,
      appToken: APP_T,
      fetch: async () => {
        throw new Error(`fail ${BOT_T}`)
      }
    })
      .call('x')
      .catch((e: unknown) => e)) as SlackError
    expect(JSON.stringify({ m: net.message, s: net.stack, e: net.error })).not.toMatch(/SECRET/)
  })

  it('reads a 429 Retry-After and uses the app token only for the socket', async () => {
    const api = createSlackApi({
      botToken: BOT_T,
      appToken: APP_T,
      fetch: async (_u, init) => new Response('{}', { status: 429, headers: { 'retry-after': '7' } })
    })
    const e = (await api.call('chat.postMessage').catch((x: unknown) => x)) as SlackError
    expect([e.status, e.retryAfter]).toEqual([429, 7])
    let auth = ''
    await createSlackApi({
      botToken: BOT_T,
      appToken: APP_T,
      fetch: async (_u, init) => {
        auth = new Headers(init?.headers).get('authorization') ?? ''
        return new Response(JSON.stringify({ ok: true, url: 'wss://wss-primary.slack.com/link' }))
      }
    }).call('apps.connections.open', {}, { token: 'app' })
    expect(auth).toBe(`Bearer ${APP_T}`)
  })

  it("opens only Slack sockets and Slack file URLs (or the dev hook's own origin)", () => {
    const real = createSlackApi({ botToken: BOT_T, appToken: APP_T })
    expect(real.socketUrlOk('wss://wss-primary.slack.com/link/?ticket=1')).toBe(true)
    expect(real.socketUrlOk('ws://wss-primary.slack.com/link')).toBe(false)
    expect(real.socketUrlOk('wss://evil.example/slack.com')).toBe(false)
    expect(real.socketUrlOk('wss://slack.com.evil.example/')).toBe(false)
    const test = createSlackApi({ botToken: BOT_T, appToken: APP_T, origin: 'http://127.0.0.1:4555' })
    expect(test.socketUrlOk('ws://127.0.0.1:4555/socket')).toBe(true)
    expect(test.socketUrlOk('ws://127.0.0.1:9999/socket')).toBe(false)
  })

  it('refuses a download from anywhere but Slack', async () => {
    const api = createSlackApi({ botToken: BOT_T, appToken: APP_T, fetch: async () => new Response('x') })
    await expect(api.download('https://evil.example/f', 10)).rejects.toThrow('bad_file_url')
    await expect(api.upload('https://evil.example/u', new Uint8Array(1), 'a')).rejects.toThrow('bad_upload_url')
  })
})

describe('slackPlain', () => {
  const names = (u: string) => (u === 'U1' ? 'Ana' : undefined)

  it('turns Slack mentions, channels, links and entities into plain text', () => {
    expect(slackPlain('hi <@U1> and <@U2>', names)).toBe('hi @Ana and @U2')
    expect(slackPlain('see <#C1|general>', names)).toBe('see #general')
    expect(slackPlain('read <https://x.io|docs> and <https://x.io>', names)).toBe('read docs (https://x.io) and https://x.io')
    expect(slackPlain('&lt;b&gt; &amp;', names)).toBe('<b> &')
  })
})

describe('threadEventsOf', () => {
  it('drops bots, the bot user, skipTs and join subtypes, keeping plain and file_share in order', () => {
    const msgs = [
      { type: 'message', user: 'U1', text: 'root', ts: '100' },
      { type: 'message', user: 'U2', bot_id: 'B1', text: 'bot msg', ts: '101' },
      { type: 'message', user: BOT, text: 'self msg', ts: '102' },
      { type: 'message', user: 'U3', subtype: 'channel_join', text: 'joined', ts: '103' },
      { type: 'message', user: 'U4', subtype: 'file_share', text: 'attached', ts: '104' },
      { type: 'message', user: 'U1', text: 'trigger mention', ts: '105' },
      { type: 'message', user: 'U5', text: 'later reply', ts: '106' }
    ]
    const kept = threadEventsOf(msgs, BOT, '105')
    expect(kept.map((m) => m.ts)).toEqual(['100', '104', '106'])
  })
})

describe('SlackAdapter.thread', () => {
  let sl: FakeSlack | null = null

  afterEach(async () => {
    await sl?.close()
    sl = null
  })

  const makeAdapter = (origin: string, logs: string[]) =>
    new SlackAdapter({
      api: createSlackApi({ botToken: FAKE_BOT_TOKEN, appToken: FAKE_APP_TOKEN, origin }),
      sleep: async () => undefined,
      now: () => 0,
      log: (line) => logs.push(line)
    })

  it('reads permalink and replies, resolving names, markup, files and root flag', async () => {
    sl = await startFakeSlack()
    sl.seedThread('C1', '100', [
      {
        type: 'message',
        user: 'U0OTHER',
        text: 'Bug in <https://x.io|docs> for <@U0OWNER>',
        ts: '100',
        files: [{ name: '../shot.png' }]
      },
      { type: 'message', user: 'U0OWNER', text: 'ask <@U0BOT>', ts: '105' },
      { type: 'message', user: 'U0OWNER', subtype: 'file_share', text: 'also &lt;this&gt;', ts: '102', files: [{ name: 'a/b.txt' }] }
    ])
    const logs: string[] = []
    const adapter = makeAdapter(sl.origin, logs)
    const ctx = await adapter.thread('C1/100', '105')
    expect(ctx.link).toBe('https://fake.slack/archives/C1/p100')
    expect(ctx.messages).toEqual([
      {
        who: 'Someone Else',
        text: 'Bug in docs (https://x.io) for @Owner',
        files: ['.._shot.png'],
        root: true
      },
      {
        who: 'Owner',
        text: 'also <this>',
        files: ['a_b.txt'],
        root: false
      }
    ])
    expect(logs).toEqual([])
    const methods = sl.calls.map((c) => c.method)
    expect(methods).toContain('chat.getPermalink')
    expect(methods).toContain('conversations.replies')
  })

  it('returns link null on permalink failure and messages null on replies failure without logging content', async () => {
    sl = await startFakeSlack()
    sl.seedThread('C1', '100', [{ type: 'message', user: 'U0OTHER', text: 'SECRET_THREAD_BODY', ts: '100' }])
    const logs: string[] = []
    const adapter = makeAdapter(sl.origin, logs)

    sl.failNext('chat.getPermalink', { error: 'message_not_found' })
    const noLink = await adapter.thread('C1/100', null)
    expect(noLink.link).toBeNull()
    expect(noLink.messages).toHaveLength(1)
    expect(logs).toContain('channels: slack thread read failed (message_not_found)')

    sl.failNext('conversations.replies', { error: 'channel_not_found' })
    const noMsgs = await adapter.thread('C1/100', null)
    expect(noMsgs.link).toBe('https://fake.slack/archives/C1/p100')
    expect(noMsgs.messages).toBeNull()
    expect(logs).toContain('channels: slack thread read failed (channel_not_found)')
    expect(logs.join('\n')).not.toContain('SECRET_THREAD_BODY')
  })
})
