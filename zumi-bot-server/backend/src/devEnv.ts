/** Dev/test env hooks (fake folder picker, permission mode, ...) are ignored when NODE_ENV is production. */
export function devEnv(name: string): string | undefined {
  return process.env['NODE_ENV'] === 'production' ? undefined : process.env[name]
}

/**
 * ZUMIBOT_CLAUDE_SDK=1: a Claude turn spawns through the Claude Agent SDK adapter instead of the CLI runner, so the two can
 * run side by side (see docs/architecture/engines.md). Anything else is off, and so is everything under NODE_ENV=production,
 * which is what the packaged desktop sets.
 */
export const claudeSdkEngineOn = (raw = devEnv('ZUMIBOT_CLAUDE_SDK')): boolean => raw === '1'

/**
 * ZUMIBOT_TEST_WAIT_SCALE: what a workflow Wait's minutes are divided by, so e2e:workflows can wait 1 minute in about
 * 1 second (60). Anything but a number of at least 1 is 1, and so is everything under NODE_ENV=production.
 */
export function testWaitScale(raw = devEnv('ZUMIBOT_TEST_WAIT_SCALE')): number {
  const n = raw === undefined || raw.trim() === '' ? NaN : Number(raw)
  return Number.isFinite(n) && n >= 1 ? n : 1
}

/**
 * ZUMIBOT_AGUI_ALLOW_LOCAL=1: a remote (AG-UI) agent may reach a loopback or private address, and plain http to loopback, so
 * the fake server and the e2e suite can serve one (docs/architecture/protocol-engines.md, Endpoint checks). Anything else is
 * off, and so is everything under NODE_ENV=production.
 */
export const aguiAllowLocal = (raw = devEnv('ZUMIBOT_AGUI_ALLOW_LOCAL')): boolean => raw === '1'

/**
 * ZUMIBOT_TEST_PEER_HTTP=1: the peer client may use plain http, and reach a loopback address, so a fake owner on 127.0.0.1
 * can serve it (docs/architecture/peer-asks.md). Anything else is off, and so is everything under NODE_ENV=production.
 */
export const peerTestHttp = (raw = devEnv('ZUMIBOT_TEST_PEER_HTTP')): boolean => raw === '1'

/**
 * ZUMIBOT_TEST_EMBED_HTTP=1: a website embed may list `http://localhost:<port>` among its origins, so the e2e probe and a local test
 * page can use one (docs/architecture/website-embed.md). Anything else is off, and so is everything under NODE_ENV=production.
 */
export const embedTestHttp = (raw = devEnv('ZUMIBOT_TEST_EMBED_HTTP')): boolean => raw === '1'

/**
 * ZUMIBOT_TEST_REMEMBER_IDLE_MS: how long a chat must be quiet before the note-taker reads it, so e2e does not wait 30 minutes
 * (docs/architecture/remembering.md). Anything but a positive number is `fallback`, and so is everything under NODE_ENV=production.
 */
export function rememberTestIdleMs(fallback: number, raw = devEnv('ZUMIBOT_TEST_REMEMBER_IDLE_MS')): number {
  const n = raw === undefined || raw.trim() === '' ? NaN : Number(raw)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

/**
 * ZUMIBOT_TEST_REMEMBER_ANYTIME=1: a held remembered finding may post at any hour, so e2e does not depend on the clock. Anything
 * else is off, and so is everything under NODE_ENV=production.
 */
export const rememberTestAnyHour = (raw = devEnv('ZUMIBOT_TEST_REMEMBER_ANYTIME')): boolean => raw === '1'
