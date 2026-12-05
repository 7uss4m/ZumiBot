// Probe: node-pty from the built bundle (backend/dist/node_modules/node-pty) opens a real PTY, resizes it and reports the
// size to the program on it, under plain Node and under the desktop's Electron run as Node (ELECTRON_RUN_AS_NODE=1, how
// Local mode starts the server). Spec: docs/superpowers/specs/2026-12-05-chat-terminal-design.md.
// Needs `npm run build:server` first (npm run probe:terminal does it) and a node-pty binary for this machine; on Linux that
// means `npm rebuild node-pty` (it compiles: python3, make and g++).
// Run directly: node zumi-bot-server/e2e/terminalProbe.mjs [--node-only]
// Exit 0 only when both runtimes print "ok"; --node-only skips the Electron leg (a container with no Electron installed).
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const PTY = fileURLToPath(new URL('../backend/dist/node_modules/node-pty', import.meta.url))
const TIMEOUT_MS = 15_000

// The marker lines are what the child prints; the checks below read only these, never the shell's own noise.
async function child() {
  const require = createRequire(import.meta.url)
  const pty = require(PTY)
  // Stage 1 prints the width at 97 columns and "ok"; it then waits for a line, so the resize lands before stage 2.
  const term = pty.spawn('bash', ['-lc', 'tput cols; printf ok; IFS= read -r _; printf "\\nsecond:"; tput cols'], {
    name: 'xterm-256color',
    cols: 97,
    rows: 30,
    cwd: process.cwd(),
    env: { ...process.env, TERM: 'xterm-256color' }
  })
  let out = ''
  let resized = false
  const done = new Promise((resolve) => {
    term.onData((d) => {
      out += d
      if (!resized && out.includes('ok')) {
        resized = true
        term.resize(120, 40)
        term.write('\n')
      }
    })
    term.onExit(() => resolve())
  })
  const timer = setTimeout(() => {
    console.log('PROBE timeout')
    term.kill()
  }, TIMEOUT_MS)
  await done
  clearTimeout(timer)
  const clean = out.replace(/\r/g, '')
  const [first = '', second = ''] = clean.split('second:')
  const pass = /\b97\b/.test(first) && first.includes('ok') && /\b120\b/.test(second)
  console.log(`PROBE ${pass ? 'ok' : 'FAILED'} ${JSON.stringify(clean)}`)
  process.exit(pass ? 0 : 1)
}

/** Electron's binary: the desktop workspace's own install, else the hoisted one. Null when none was downloaded. */
function electronBinary() {
  for (const base of [new URL('../../zumi-bot-desktop/', import.meta.url), new URL('../../', import.meta.url)]) {
    try {
      const p = createRequire(new URL('package.json', base))('electron')
      if (typeof p === 'string' && existsSync(p)) return p
    } catch {
      /* not installed there, or its binary was never downloaded */
    }
  }
  return null
}

function leg(label, command, env) {
  const r = spawnSync(command, [fileURLToPath(import.meta.url), '--child'], {
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: TIMEOUT_MS + 5_000
  })
  const line =
    `${r.stdout ?? ''}${r.stderr ?? ''}`.split('\n').find((l) => l.startsWith('PROBE')) ??
    `no result: ${(r.stderr || r.error?.message || '').slice(0, 400)}`
  const ok = r.status === 0 && line.startsWith('PROBE ok')
  console.log(`${label}: ${ok ? 'ok' : 'FAILED'}${ok ? '' : ` (${line})`}`)
  return ok
}

if (process.argv.includes('--child')) {
  await child()
} else {
  if (!existsSync(PTY)) {
    console.error(`${PTY} is missing. Run 'npm run build:server' first.`)
    process.exit(2)
  }
  const results = [leg('node', process.execPath, {})]
  if (process.argv.includes('--node-only')) {
    console.log('electron: skipped (--node-only)')
  } else {
    const electron = electronBinary()
    if (!electron) {
      console.error(`electron: FAILED (no Electron binary under ${here}../../; run \`node node_modules/electron/install.js\`)`)
      results.push(false)
    } else {
      results.push(leg('electron', electron, { ELECTRON_RUN_AS_NODE: '1' }))
    }
  }
  process.exit(results.every(Boolean) ? 0 : 1)
}
