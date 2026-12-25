import { execFile } from 'node:child_process'
import { readdir, readFile, readlink } from 'node:fs/promises'
import net from 'node:net'
import { INSPECTOR_PORTS, PREVIEW_LIMITS } from '@zumibot/shared/preview'

/*
 * Which HTTP ports a process group listens on. Only sockets owned by the group's own pids count, so a port that merely
 * happens to be open on the machine can never become a proxy target. Linux (/proc) and macOS (ps, lsof); elsewhere [].
 */

export interface FoundPort {
  port: number
  address: '127.0.0.1' | '::1'
}

const run = (cmd: string, args: string[]): Promise<string> =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: 5000, windowsHide: true, maxBuffer: 4 << 20 }, (_e, stdout) => resolve(String(stdout ?? '')))
  })

/** Pids of `ps -A -o pid=,pgid=` output whose group is exactly `pgid`. */
export function parsePsPidPgid(stdout: string, pgid: number): number[] {
  const out: number[] = []
  for (const line of stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(line)
    if (m && Number(m[2]) === pgid && Number(m[1]) > 0) out.push(Number(m[1]))
  }
  return out
}

/** Pids whose process group is `pgid`. */
export async function groupPids(pgid: number): Promise<number[]> {
  if (!Number.isSafeInteger(pgid) || pgid <= 1) return []
  if (process.platform === 'darwin') {
    // BSD `ps -g` may not select by group, so list everything and filter here.
    return parsePsPidPgid(await run('ps', ['-A', '-o', 'pid=,pgid=']), pgid)
  }
  if (process.platform !== 'linux') return []
  let names: string[]
  try {
    names = await readdir('/proc')
  } catch {
    return []
  }
  const out: number[] = []
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue
    try {
      const stat = await readFile(`/proc/${name}/stat`, 'utf8')
      // Field 2 (comm) may hold spaces and parentheses: count fields after its last `)`. rest[2] is field 5, pgrp.
      const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
      if (Number(rest[2]) === pgid) out.push(Number(name))
    } catch {
      /* gone meanwhile */
    }
  }
  return out
}

// Little-endian 32-bit words, as /proc/net prints them.
const word = (hex: string): string => hex.match(/../g)!.reverse().join('')

function hexAddress(hex: string, family: 4 | 6): FoundPort['address'] | null {
  if (family === 4) {
    if (hex === '0100007F') return '127.0.0.1'
    if (hex === '00000000') return '127.0.0.1'
    return null
  }
  const h = hex.toUpperCase()
  if (h === '00000000000000000000000001000000') return '::1'
  if (h === '00000000000000000000000000000000') return '::1'
  // IPv4-mapped (::ffff:a.b.c.d): a dual-stack socket on a v4 address is reachable over v4.
  if (h.startsWith('0000000000000000FFFF0000')) return hexAddress(h.slice(24), 4)
  return null
}

/** Listening sockets of one /proc/net/tcp or tcp6 table: loopback and wildcard binds only, with their inode. */
export function parseProcNet(text: string, family: 4 | 6): { port: number; address: FoundPort['address']; inode: string }[] {
  const out: { port: number; address: FoundPort['address']; inode: string }[] = []
  for (const line of text.split('\n')) {
    const f = line.trim().split(/\s+/)
    // f[1] local address:port, f[3] state (0A is LISTEN), f[9] inode.
    if (f.length < 10 || f[3] !== '0A') continue
    const m = /^([0-9A-Fa-f]+):([0-9A-Fa-f]{4})$/.exec(f[1])
    if (!m || m[1].length !== (family === 4 ? 8 : 32)) continue
    const address = hexAddress(m[1], family)
    const port = parseInt(m[2], 16)
    if (!address || !port || !/^\d+$/.test(f[9]) || f[9] === '0') continue
    out.push({ port, address, inode: f[9] })
  }
  return out
}

async function linuxListening(pids: number[]): Promise<FoundPort[]> {
  const owned = new Map<string, number>() // inode -> position of the owning pid
  for (const [i, pid] of pids.entries()) {
    let fds: string[]
    try {
      fds = await readdir(`/proc/${pid}/fd`)
    } catch {
      continue
    }
    for (const fd of fds) {
      try {
        const m = /^socket:\[(\d+)\]$/.exec(await readlink(`/proc/${pid}/fd/${fd}`))
        if (m && !owned.has(m[1])) owned.set(m[1], i)
      } catch {
        /* closed meanwhile */
      }
    }
  }
  if (owned.size === 0) return []
  const hits: { port: number; address: FoundPort['address']; at: number }[] = []
  for (const [file, family] of [
    ['tcp', 4],
    ['tcp6', 6]
  ] as const) {
    let text = ''
    try {
      text = await readFile(`/proc/net/${file}`, 'utf8')
    } catch {
      continue
    }
    for (const s of parseProcNet(text, family)) {
      const at = owned.get(s.inode)
      if (at !== undefined) hits.push({ port: s.port, address: s.address, at })
    }
  }
  // By owning pid, then port: a stable order, so the caller's "first seen" is not shuffled by table order.
  return hits.sort((a, b) => a.at - b.at || a.port - b.port).map(({ port, address }) => ({ port, address }))
}

/** `lsof -Fpn` output: loopback and wildcard listeners only. The pid lines are not needed, `-p` already limits the pids. */
export function parseLsofListen(text: string): FoundPort[] {
  const out: FoundPort[] = []
  for (const line of text.split('\n')) {
    const m = /^n(\*|127\.0\.0\.1|\[::1\]|\[::\]):(\d+)$/.exec(line)
    if (!m) continue
    out.push({ port: Number(m[2]), address: m[1] === '[::1]' || m[1] === '[::]' ? '::1' : '127.0.0.1' })
  }
  return out
}

const macListening = async (pids: number[]): Promise<FoundPort[]> =>
  parseLsofListen(await run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-a', '-p', pids.join(','), '-Fpn']))

/** Loopback and wildcard TCP listeners owned by `pids`. Wildcard maps to the loopback address of its family. */
export async function listeningPorts(pids: number[]): Promise<FoundPort[]> {
  const safe = pids.filter((p) => Number.isSafeInteger(p) && p > 0)
  if (safe.length === 0) return []
  if (process.platform === 'linux') return linuxListening(safe)
  if (process.platform === 'darwin') return macListening(safe)
  return []
}

/** One request on a fresh socket; resolves with what the server sent until `enough` says stop. Never hangs, always destroys. */
function exchange(p: FoundPort, request: string, timeoutMs: number, enough: (buf: string) => boolean): Promise<string> {
  return new Promise((resolve) => {
    let buf = ''
    let settled = false
    const sock = net.connect({ host: p.address, port: p.port })
    const finish = (): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      sock.destroy()
      resolve(buf)
    }
    const timer = setTimeout(finish, timeoutMs)
    sock.setNoDelay(true)
    sock.on('connect', () => sock.write(request))
    sock.on('data', (d) => {
      buf += d.toString('latin1')
      if (buf.length > 8192 || enough(buf)) finish()
    })
    sock.on('error', finish)
    sock.on('close', finish)
    sock.on('end', finish)
  })
}

const isStatusLine = (buf: string): boolean => /^HTTP\/1\./.test(buf)

/** Whether the port speaks HTTP, and whether it is a debugger (their /json/version names the Browser or V8). */
export async function probeHttp(p: FoundPort, timeoutMs: number): Promise<'http' | 'inspector' | 'no'> {
  if (INSPECTOR_PORTS.includes(p.port)) return 'inspector'
  const head = await exchange(
    p,
    `HEAD / HTTP/1.1\r\nHost: localhost:${p.port}\r\nConnection: close\r\n\r\n`,
    timeoutMs,
    (b) => b.length >= 7
  )
  if (!isStatusLine(head)) return 'no'
  const body = await exchange(
    p,
    `GET /json/version HTTP/1.1\r\nHost: localhost:${p.port}\r\nConnection: close\r\n\r\n`,
    timeoutMs,
    (b) => b.includes('"Browser"') || b.includes('"V8-Version"')
  )
  return isStatusLine(body) && (body.includes('"Browser"') || body.includes('"V8-Version"')) ? 'inspector' : 'http'
}

/** HTTP ports of the group, first seen first, without `exclude` and inspectors; at most `PREVIEW_LIMITS.perProcess`. */
export async function scanPorts(pgid: number, exclude: ReadonlySet<number>): Promise<FoundPort[]> {
  const pids = await groupPids(pgid)
  if (pids.length === 0) return []
  const seen = new Set<number>()
  const cands: FoundPort[] = []
  for (const f of await listeningPorts(pids)) {
    if (exclude.has(f.port) || seen.has(f.port)) continue
    seen.add(f.port)
    cands.push(f)
  }
  const kinds = await Promise.all(cands.map((c) => probeHttp(c, PREVIEW_LIMITS.probeMs)))
  return cands.filter((_c, i) => kinds[i] === 'http').slice(0, PREVIEW_LIMITS.perProcess)
}
