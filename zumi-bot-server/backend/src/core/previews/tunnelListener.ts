import { createServer } from 'node:http'
import type { Socket } from 'node:net'
import { createLimiter } from '../../auth/rateLimit'
import { servePreview, upgradePreview, type PreviewHttp } from '../../http/preview'
import type { PreviewService } from './previewService'

export async function openTunnelListener(previews: PreviewService, linkId: string) {
  const sockets = new Set<Socket>()
  let hostname: string | null = null
  const ctx = (): PreviewHttp => ({ previews, host: { kind: 'tunnel', linkId }, secure: true, limiter, tunnel: true })
  const limiter = createLimiter({ now: Date.now })
  const accepts = (host: string | undefined): boolean => hostname !== null && host === hostname
  // This listener has no app router or sign-in gate.
  const server = createServer((req, res) => {
    if (!accepts(req.headers.host)) {
      res.writeHead(404).end('This preview has ended.')
      return
    }
    void servePreview(req, res, ctx())
  })
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  server.on('upgrade', (req, socket, head) => {
    if (!accepts(req.headers.host)) {
      socket.destroy()
      return
    }
    void upgradePreview(req, socket, head, ctx())
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return {
    port: (server.address() as { port: number }).port,
    pin(url: string): void {
      hostname = new URL(url).host
    },
    close(): void {
      for (const socket of sockets) socket.destroy()
      server.close()
    }
  }
}
