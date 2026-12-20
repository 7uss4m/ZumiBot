import { spawn, type ChildProcess } from 'node:child_process'
import net from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { groupPids, parseLsofListen, parseProcNet, parsePsPidPgid, probeHttp, scanPorts } from '../../../src/core/previews/portScan'

const linux = process.platform === 'linux'
const children: ChildProcess[] = []

const HTTP_SRV = (host: string): string =>
  `const s=require('http').createServer((q,r)=>r.end('ok'));s.listen(0,'${host}',()=>console.log(s.address().port))`

/** A detached child (own process group); resolves with it and the port it printed. */
function start(code: string): Promise<{ pid: number; port: number }> {
  const c = spawn(process.execPath, ['-e', code], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
  children.push(c)
  return new Promise((resolve, reject) => {
    c.once('error', reject)
    c.once('exit', () => reject(new Error('child exited early')))
    c.stdout!.once('data', (d) => resolve({ pid: c.pid!, port: Number(String(d).trim()) }))
  })
}

afterEach(() => {
  for (const c of children.splice(0)) {
    try {
      process.kill(-c.pid!, 'SIGKILL')
    } catch {
      /* already gone */
    }
  }
})

const ipv6 = await new Promise<boolean>((resolve) => {
  const s = net.createServer()
  s.once('error', () => resolve(false))
  s.listen(0, '::1', () => s.close(() => resolve(true)))
})

describe('parseProcNet', () => {
  const head = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode'
  const line = (local: string, st: string, inode: number): string =>
    `   0: ${local} 00000000:0000 ${st} 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 1 0000000000000000 100 0 0 10 0`

  it('reads loopback and wildcard listeners of tcp', () => {
    const text = [head, line('0100007F:1F90', '0A', 111), line('00000000:0050', '0A', 222), line('0100007F:1F91', '01', 333)].join('\n')
    expect(parseProcNet(text, 4)).toEqual([
      { port: 8080, address: '127.0.0.1', inode: '111' },
      { port: 80, address: '127.0.0.1', inode: '222' }
    ])
  })

  it('drops other interfaces', () => {
    expect(parseProcNet([head, line('0A01A8C0:1F90', '0A', 1)].join('\n'), 4)).toEqual([])
  })

  it('reads tcp6: ::1, ::, and IPv4-mapped', () => {
    const text = [
      head,
      line('00000000000000000000000001000000:1F90', '0A', 1),
      line('00000000000000000000000000000000:1F91', '0A', 2),
      line('0000000000000000FFFF00000100007F:1F92', '0A', 3),
      line('0000000000000000FFFF000000000000:1F93', '0A', 4),
      line('0000000000000000FFFF00000A01A8C0:1F94', '0A', 5),
      line('B80D01200000000000000000FF000000:1F95', '0A', 6)
    ].join('\n')
    expect(parseProcNet(text, 6)).toEqual([
      { port: 8080, address: '::1', inode: '1' },
      { port: 8081, address: '::1', inode: '2' },
      { port: 8082, address: '127.0.0.1', inode: '3' },
      { port: 8083, address: '127.0.0.1', inode: '4' }
    ])
  })

  it('skips malformed lines', () => {
    expect(parseProcNet('garbage\n\n0: zz', 4)).toEqual([])
  })
})

describe('parsePsPidPgid', () => {
  it('keeps only pids of exactly that group, with mixed whitespace', () => {
    const out = '  100   100\n\t101  100 \n102 1000\n 1 1\n99  10\nbad line\n  103\t100\n'
    expect(parsePsPidPgid(out, 100)).toEqual([100, 101, 103])
    expect(parsePsPidPgid(out, 10)).toEqual([99])
    expect(parsePsPidPgid(out, 5)).toEqual([])
  })
})

describe('parseLsofListen', () => {
  it('maps wildcard and loopback, drops other interfaces', () => {
    const out = 'p111\nf10\nn*:3000\np222\nn[::1]:3000\nn127.0.0.1:5173\nn192.168.1.10:8080\nn[fe80::1]:9000\n'
    expect(parseLsofListen(out)).toEqual([
      { port: 3000, address: '127.0.0.1' },
      { port: 3000, address: '::1' },
      { port: 5173, address: '127.0.0.1' }
    ])
  })
})

describe('probeHttp', () => {
  it('skips probing for inspector ports', async () => {
    expect(await probeHttp({ port: 9229, address: '127.0.0.1' }, 200)).toBe('inspector')
  })

  it('says no for a closed port', async () => {
    const free = await new Promise<number>((r) => {
      const s = net.createServer().listen(0, '127.0.0.1', () => {
        const p = (s.address() as net.AddressInfo).port
        s.close(() => r(p))
      })
    })
    expect(await probeHttp({ port: free, address: '127.0.0.1' }, 300)).toBe('no')
  })

  it('times out on a server that accepts and stays silent', async () => {
    const sockets: net.Socket[] = []
    const s = net.createServer((c) => sockets.push(c))
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r))
    const t0 = Date.now()
    const res = await probeHttp({ port: (s.address() as net.AddressInfo).port, address: '127.0.0.1' }, 200)
    expect(res).toBe('no')
    expect(Date.now() - t0).toBeLessThan(1500)
    sockets.forEach((c) => c.destroy())
    s.close()
  })

  it('detects an inspector by /json/version after an HTTP status', async () => {
    const s = (await import('node:http')).createServer((q, r) => r.end(q.url === '/json/version' ? '{"Browser":"node.js/v22"}' : 'ok'))
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r))
    expect(await probeHttp({ port: (s.address() as net.AddressInfo).port, address: '127.0.0.1' }, 500)).toBe('inspector')
    s.close()
  })

  it('says http for a plain server', async () => {
    const s = (await import('node:http')).createServer((_q, r) => r.end('ok'))
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r))
    expect(await probeHttp({ port: (s.address() as net.AddressInfo).port, address: '127.0.0.1' }, 500)).toBe('http')
    s.close()
  })
})

describe.skipIf(!linux)('scanPorts', () => {
  it('finds a v4 http server of the group', async () => {
    const { pid, port } = await start(HTTP_SRV('127.0.0.1'))
    expect(await scanPorts(pid, new Set())).toEqual([{ port, address: '127.0.0.1' }])
  })

  it.skipIf(!ipv6)('finds a server bound to ::1 only', async () => {
    const { pid, port } = await start(HTTP_SRV('::1'))
    expect(await scanPorts(pid, new Set())).toEqual([{ port, address: '::1' }])
  })

  it('ignores a listener that never speaks HTTP', async () => {
    const { pid } = await start(`const s=require('net').createServer(()=>{});s.listen(0,'127.0.0.1',()=>console.log(s.address().port))`)
    expect(await scanPorts(pid, new Set())).toEqual([])
  })

  it('finds a server of a child that stayed in the group', async () => {
    const inner = HTTP_SRV('127.0.0.1')
    const { pid, port } = await start(
      `const c=require('child_process').spawn(process.execPath,['-e',${JSON.stringify(inner)}],{stdio:['ignore','pipe','ignore']});c.stdout.on('data',d=>console.log(String(d).trim()))`
    )
    expect(await groupPids(pid)).toContain(pid)
    expect(await scanPorts(pid, new Set())).toEqual([{ port, address: '127.0.0.1' }])
    expect((await groupPids(pid)).length).toBeGreaterThanOrEqual(2)
  })

  it('drops excluded ports', async () => {
    const { pid, port } = await start(HTTP_SRV('127.0.0.1'))
    expect(await scanPorts(pid, new Set([port]))).toEqual([])
  })

  it('never reports the port of another group', async () => {
    const a = await start(HTTP_SRV('127.0.0.1'))
    const b = await start(HTTP_SRV('127.0.0.1'))
    expect(await scanPorts(a.pid, new Set())).toEqual([{ port: a.port, address: '127.0.0.1' }])
    expect(await scanPorts(b.pid, new Set())).toEqual([{ port: b.port, address: '127.0.0.1' }])
  })

  it('returns nothing for a group that is gone', async () => {
    expect(await scanPorts(2 ** 22 - 5, new Set())).toEqual([])
  })
})
