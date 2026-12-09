import type { IncomingMessage, ServerResponse } from 'node:http'
import { MINIAPP_CHANNEL } from '@zumibot/shared/miniApps'

// The widget's own CSP, sent as a header: it replaces the app page's, which a srcdoc frame would inherit.
export const MINIAPP_FRAME_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"

// Holds no data: it asks the parent for the widget document once and writes it in. document.open keeps this
// response's CSP, and the frame's sandbox (no allow-same-origin) keeps it an opaque origin.
const PAGE = `<!doctype html><html><head><meta charset="utf-8"></head><body><script>
(function () {
  var CHANNEL = ${JSON.stringify(MINIAPP_CHANNEL)};
  var done = false;
  window.addEventListener('message', function (e) {
    if (done || e.source !== window.parent) return;
    var d = e.data;
    if (!d || d.channel !== CHANNEL || d.type !== 'zumi:load' || typeof d.html !== 'string') return;
    done = true;
    document.open();
    document.write(d.html);
    document.close();
  });
  window.parent.postMessage({ channel: CHANNEL, type: 'zumi:frame-ready' }, '*');
})();
</script></body></html>`

export function serveMiniAppFrame(req: IncomingMessage, res: ServerResponse): void {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Length': 0 })
    res.end()
    return
  }
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': MINIAPP_FRAME_CSP,
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(PAGE)
  })
  res.end(req.method === 'HEAD' ? undefined : PAGE)
}
