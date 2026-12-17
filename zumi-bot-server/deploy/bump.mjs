import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { addSection, changelogSection } from './changelog.mjs'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

/** Only a level or a plain X.Y.Z reaches npm, so no option or shell text can ride along. */
export function bumpArg(arg) {
  if (typeof arg === 'string' && /^(?:patch|minor|major|(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/.test(arg)) return arg
  throw new Error('usage: bump.mjs <patch|minor|major|X.Y.Z>')
}

// Windows has no `npm` executable, only `npm.cmd`, which cannot be spawned without a shell. Under `npm run` npm names its
// own script in npm_execpath, so it runs through this same node on every platform.
function npmCommand(args) {
  const cli = process.env.npm_execpath
  return cli && /\.c?js$/.test(cli) ? [process.execPath, [cli, ...args]] : ['npm', args]
}

function run(cmd, args) {
  if (cmd === 'npm') [cmd, args] = npmCommand(args)
  const r = spawnSync(cmd, args, { cwd: repoRoot, stdio: 'inherit' })
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed (${r.status === null ? `signal ${r.signal}` : `exit ${r.status}`})`)
}

/**
 * 0.8.0 is the last desktop app that cannot update itself: the first release after it raises MIN_DESKTOP, so those apps
 * are told to install by hand. Any later value is a choice someone made, and stays.
 */
export function raiseMinDesktop(source, version) {
  return source.replace(/^(export const MIN_DESKTOP = ')0\.8\.0(')/m, `$1${version}$2`)
}

function bump(arg) {
  const level = bumpArg(arg)
  run('npm', ['version', level, '--workspaces', '--no-git-tag-version', '--no-workspaces-update'])
  run('npm', ['run', 'bump:lock'])
  const version = JSON.parse(readFileSync(join(repoRoot, 'zumi-bot-server', 'backend', 'package.json'), 'utf8')).version
  const file = join(repoRoot, 'CHANGELOG.md')
  const text = existsSync(file) ? readFileSync(file, 'utf8') : '# Changelog\n'
  const next = addSection(text, version, new Date().toISOString().slice(0, 10))
  writeFileSync(file, next)
  const update = join(repoRoot, 'zumi-bot-server', 'shared', 'src', 'update.ts')
  writeFileSync(update, raiseMinDesktop(readFileSync(update, 'utf8'), version))
  console.log(`${changelogSection(next, version) ? 'Check the notes in' : 'Fill in'} CHANGELOG.md for v${version}`)
}

function isEntry() {
  try {
    return Boolean(process.argv[1]) && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])
  } catch {
    return false // e.g. `node -`: argv[1] is not a file
  }
}
if (isEntry()) {
  try {
    bump(process.argv[2])
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e))
    process.exitCode = 1
  }
}
