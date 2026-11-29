export interface ScreenConfig {
  // How long a look waits for the user's click before it expires.
  waitMs: number
}

const WAIT_MIN_MS = 10_000
const WAIT_MAX_MS = 3_600_000

export function loadScreenConfig(env: NodeJS.ProcessEnv): ScreenConfig {
  const variable = 'ZUMIBOT_SCREEN_WAIT_MS'
  const raw = env[variable]
  if (raw === undefined || raw === '') return { waitMs: 600_000 }
  const value = Number(raw)
  // The message names the variable only: the value could be anything the user typed.
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < WAIT_MIN_MS || value > WAIT_MAX_MS) {
    throw new Error(`${variable} must be an integer from ${WAIT_MIN_MS} to ${WAIT_MAX_MS}`)
  }
  return { waitMs: value }
}
