// Makes backend/src/http/login/snow.js, the sign-in and setup pages' snow, from src/snowEngine.ts: those pages load
// before the app and cannot import it. Run after changing the engine: npm run gen:login-snow -w @zumibot/frontend
// (tests/loginSnow.test.ts fails while the two differ).
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { transform } from 'sucrase'

export const ENGINE = fileURLToPath(new URL('../src/snowEngine.ts', import.meta.url))
export const LOGIN_SNOW = fileURLToPath(new URL('../../backend/src/http/login/snow.js', import.meta.url))

const HEADER = `// Generated from frontend/src/snowEngine.ts by \`npm run gen:login-snow -w @zumibot/frontend\`: do not edit.
// The sign-in and setup pages' snow, loaded as a module (no inline script is allowed by the CSP).
`

const START = `
// The sign-in and setup pages: piles on their card.
if (snowEnabled()) {
  startSnow()
  startPiles([{ selector: '.card', maxH: 70 }])
}
`

export function loginSnow(source = readFileSync(ENGINE, 'utf8')) {
  const { code } = transform(source, { transforms: ['typescript'], disableESTransforms: true })
  return HEADER + code.trimEnd() + '\n' + START
}

if (process.argv[1] === fileURLToPath(import.meta.url)) writeFileSync(LOGIN_SNOW, loginSnow())
