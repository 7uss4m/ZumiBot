// Downloads the wake word model's three int8 files into wake/ (they are gitignored). Run by `npm run build`.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const wakeDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'wake')

const ARCHIVE_URL =
  'https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01.tar.bz2'
const ARCHIVE_SHA256 = 'f170013b4716e41b62b9bfd809687c207cef798ef9bc6534d524e17af9b6561a'
// Keep in step with WAKE_MODEL_FILES in src/wake/keywords.ts.
const FILES = {
  'encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx': '1e721676515bcd42a186979733981213c66c80db680e1cc582dfedf3be76e678',
  'decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx': 'e40ff43297abe815e8898494c17e71bba2152d9d40fa3eb803f75d0f7533329a',
  'joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx': 'eae9da0c7e1e6c6a3f4cc42d167899c388f6c6701b94cb96320e4f55df79624c'
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')
const fail = (msg) => {
  console.error(`fetch:wake: ${msg}`)
  process.exit(1)
}
const fileOk = (name) => {
  const path = join(wakeDir, name)
  return existsSync(path) && sha256(readFileSync(path)) === FILES[name]
}

// Reads a tar archive held in memory: yields { name, data } for regular files. GNU tar keeps a name over 100 bytes
// in a preceding "L" entry, which is how the .int8.onnx names of this archive are stored.
function* tarFiles(tar) {
  const text = (start, end) => tar.toString('utf8', start, end).replace(/\0.*$/s, '')
  let longName = ''
  for (let off = 0; off + 512 <= tar.length;) {
    if (tar.subarray(off, off + 512).every((b) => b === 0)) return
    // GNU tar ("ustar  ") reuses the prefix bytes for timestamps, so the prefix counts only for POSIX ustar.
    const prefix = tar.toString('latin1', off + 257, off + 263) === 'ustar\0' ? text(off + 345, off + 500) : ''
    const name = longName || (prefix ? `${prefix}/` : '') + text(off, off + 100)
    const size = parseInt(text(off + 124, off + 136).trim() || '0', 8)
    const type = String.fromCharCode(tar[off + 156])
    const start = off + 512
    const data = tar.subarray(start, start + size)
    longName = type === 'L' ? text(start, start + size) : ''
    if (type === '0' || type === '\0') yield { name, data }
    off = start + Math.ceil(size / 512) * 512
  }
}

mkdirSync(wakeDir, { recursive: true })
const missing = Object.keys(FILES).filter((name) => !fileOk(name))
if (missing.length === 0) {
  console.log('fetch:wake: model files are present')
  process.exit(0)
}

console.log(`fetch:wake: downloading ${ARCHIVE_URL}`)
// A stalled connection must not hang the build: the timer also covers the body, so a stall mid-download fails too.
const ARCHIVE_NAME = ARCHIVE_URL.split('/').pop()
const downloadFailed = (e) =>
  fail(e?.name === 'TimeoutError' ? `downloading ${ARCHIVE_NAME} timed out after 120 s` : `download failed: ${e.message}`)
const res = await fetch(ARCHIVE_URL, { signal: AbortSignal.timeout(120_000) }).catch(downloadFailed)
if (!res.ok) fail(`download failed: HTTP ${res.status}`)
const archive = Buffer.from(await res.arrayBuffer().catch(downloadFailed))
if (sha256(archive) !== ARCHIVE_SHA256) fail('the archive SHA-256 does not match, nothing was written')

const tar = require('seek-bzip').decode(archive)
const found = new Map()
for (const { name, data } of tarFiles(tar)) {
  const base = name.split('/').pop()
  if (missing.includes(base)) found.set(base, data)
}
for (const name of missing) {
  const data = found.get(name)
  if (!data) fail(`${name} is not in the archive`)
  if (sha256(data) !== FILES[name]) fail(`${name} does not match its SHA-256, nothing was written for it`)
  const tmp = join(wakeDir, `${name}.part`)
  writeFileSync(tmp, data)
  renameSync(tmp, join(wakeDir, name))
  console.log(`fetch:wake: wrote ${name}`)
}
