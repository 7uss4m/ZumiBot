import { expect, it } from 'vitest'
import { request } from 'node:http'
import { openTunnelListener } from '../../../src/core/previews/tunnelListener'
import type { PreviewService } from '../../../src/core/previews/previewService'

it('never dispatches unauthenticated app routes or accepts a different Host', async () => {
  const previews = { byHost: () => null } as unknown as PreviewService
  const listener = await openTunnelListener(previews, 'pl_test')
  listener.pin('https://fake.trycloudflare.com')
  try {
    for (const path of ['/api/settings', '/ws', '/', '/__zumi/tls-ask', '/preview/pv_test']) {
      const status = await new Promise<number>((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port: listener.port, path, headers: { host: 'fake.trycloudflare.com' } }, (res) => {
          res.resume()
          resolve(res.statusCode!)
        })
        req.on('error', reject)
        req.end()
      })
      expect(status).toBe(404)
    }
  } finally {
    listener.close()
  }
})
