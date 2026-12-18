import { randomBytes } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { clientIp } from '../auth/guard'
import type { Limiter } from '../auth/rateLimit'
import { MINIAPP_CHANNEL, MINIAPP_FRAME_PATH } from '@zumibot/shared/miniApps'
import { MINIAPP_SHARE_POLL_MS } from '@zumibot/shared/miniAppShare'
import { SHARE_REFUSED } from '@zumibot/shared/miniAppShareHost'

export type MiniAppShareFeed = { value: unknown; updatedAt: number } | null | { paused: true } | undefined

export interface MiniAppShareSource {
  doc(token: string): Promise<string | null>
  title(token: string): string | null
  /** True when the token names a live link, paused or not. */
  known(token: string): boolean
  /** undefined = no live link (or paused for code), as the chat share's null. */
  data(token: string): Promise<MiniAppShareFeed>
}

const GONE = 'This link has expired or was revoked.\n'

const COMMON = {
  'Cache-Control': 'no-store, private',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer'
}

const cspFor = (nonce: string): string =>
  `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`

/**
 * The shell's host logic as plain JS (a nonce'd inline script cannot import). It mirrors `createShareHost` in
 * shared/src/miniAppShareHost.ts; a test runs both on the same messages. `d.channel` is the bridge channel.
 */
export const SHELL_HOST_SOURCE = `function createShareHostJs(d) {
  var state = {};
  var REFUSED = ['readFile', 'sendPrompt', 'runWorkflow', 'ask'];
  function asObject(v) { return typeof v === 'object' && v !== null && !Array.isArray(v) ? v : {}; }
  function ok(id, result) { d.post({ channel: d.channel, nonce: d.nonce, id: id, ok: true, result: result }); }
  function fail(id, error) { d.post({ channel: d.channel, nonce: d.nonce, id: id, ok: false, error: error }); }
  return {
    onPortMessage: function (msg) {
      var m = asObject(msg);
      if (m.channel !== d.channel || m.nonce !== d.nonce) return;
      if (m.type === 'error' || m.type === 'resize') return;
      if (m.id === undefined || m.id === null) return;
      var params = asObject(m.params);
      var method = m.method;
      if (method === 'data.get') return ok(m.id, d.data());
      if (method === 'state.get') {
        var key = params.key;
        if (typeof key !== 'string') return ok(m.id, Object.assign({}, state));
        return ok(m.id, Object.prototype.hasOwnProperty.call(state, key) ? state[key] : undefined);
      }
      if (method === 'state.set') {
        if (typeof params.key === 'string') {
          if (params.value === undefined) delete state[params.key];
          else state[params.key] = params.value;
        } else state = Object.assign({}, asObject(params.state));
        return ok(m.id, true);
      }
      if (typeof method === 'string' && REFUSED.indexOf(method) !== -1) return fail(m.id, ${JSON.stringify(SHARE_REFUSED)});
      fail(m.id, 'Bridge request rejected');
    },
    pushData: function () { d.post({ channel: d.channel, nonce: d.nonce, type: 'zumi:data', data: d.data() }); }
  };
}`

const SHELL_SCRIPT = `${SHELL_HOST_SOURCE}
(function () {
  var CHANNEL = ${JSON.stringify(MINIAPP_CHANNEL)};
  var POLL_MS = ${MINIAPP_SHARE_POLL_MS};
  var cfg = JSON.parse(document.getElementById('zumi-share').textContent);
  var frame = document.getElementById('app');
  var statusEl = document.getElementById('status');
  document.getElementById('title').textContent = cfg.title;
  document.title = cfg.title;
  var port = null;
  var last = null;
  var mode = 'live'; // live | paused | gone
  var host = createShareHostJs({
    channel: CHANNEL,
    nonce: cfg.nonce,
    post: function (msg) { if (port) port.postMessage(msg); },
    data: function () { return last; }
  });

  function ago(ms) {
    var s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (s < 60) return 'just now';
    var m = Math.floor(s / 60);
    if (m < 60) return m + ' min ago';
    var h = Math.floor(m / 60);
    if (h < 24) return h + ' h ago';
    return Math.floor(h / 24) + ' d ago';
  }
  function render() {
    if (mode === 'gone') statusEl.textContent = 'This link has expired or was revoked.';
    else if (mode === 'paused') statusEl.textContent = 'Updates paused by the owner';
    else statusEl.textContent = last && typeof last.updatedAt === 'number' ? 'Read-only \\u00b7 data updated ' + ago(last.updatedAt) : 'Read-only';
  }

  function poll() {
    if (mode === 'gone') return Promise.resolve();
    var url = location.pathname.replace(/\\/+$/, '') + '/data';
    return fetch(url, { cache: 'no-store', credentials: 'omit' }).then(function (r) {
      if (r.status === 404) { mode = 'gone'; return; }
      if (!r.ok) return;
      return r.json().then(function (j) {
        if (j && j.paused === true) { mode = 'paused'; return; }
        mode = 'live';
        var next = j && typeof j === 'object' ? j : null;
        var changed = (next ? next.updatedAt : null) !== (last ? last.updatedAt : null);
        last = next;
        if (changed) host.pushData();
      });
    }).catch(function () {}).then(render);
  }

  var first = poll();
  window.addEventListener('message', function (e) {
    if (e.source !== frame.contentWindow) return;
    var d = e.data;
    if (!d || typeof d !== 'object' || d.channel !== CHANNEL) return;
    if (d.type === 'zumi:frame-ready') {
      first.then(function () { frame.contentWindow.postMessage({ channel: CHANNEL, type: 'zumi:load', html: cfg.doc }, '*'); });
      return;
    }
    if (d.type === 'zumi:init' && d.nonce === cfg.nonce && !port && e.ports && e.ports[0]) {
      port = e.ports[0];
      port.onmessage = function (pe) { host.onPortMessage(pe.data); };
      if (port.start) port.start();
    }
  });
  setInterval(function () { if (document.visibilityState === 'visible') poll(); }, POLL_MS);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') poll(); });
  setInterval(render, 15000);
})();`

const STYLE = `html,body{margin:0;height:100%;font-family:system-ui,-apple-system,sans-serif;background:#fff;color:#1a1a1a}
body{display:flex;flex-direction:column}
.bar{display:flex;gap:12px;align-items:center;padding:6px 12px;font-size:12px;border-bottom:1px solid #e0e5ee;background:#f7f8fa}
.bar #title{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bar #status{color:#5b6472;flex:1;white-space:nowrap}
.bar .brand{color:#8a93a1;white-space:nowrap}
iframe{flex:1;width:100%;border:0}
@media (prefers-color-scheme:dark){html,body{background:#14161a;color:#e8eaee}.bar{background:#1b1e24;border-color:#2a2f38}.bar #status{color:#a3acb9}}`

/** `<` is escaped, so no stored byte can close the JSON element or open a tag. */
const embedJson = (v: unknown): string => JSON.stringify(v).replace(/</g, '\\u003c')

/** The bridge script puts the nonce in the stored document first; the app's own code comes after it. */
export function docNonce(doc: string): string | null {
  const m = /var NONCE = ("(?:[^"\\]|\\.)*");/.exec(doc)
  if (!m) return null
  try {
    const v: unknown = JSON.parse(m[1]!)
    return typeof v === 'string' ? v : null
  } catch {
    return null
  }
}

export function shellPage(o: { title: string; doc: string; nonce: string; hostNonce: string }): string {
  const cfg = embedJson({ title: o.title, doc: o.doc, nonce: o.hostNonce })
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Shared app</title><style>${STYLE}</style></head><body>
<div class="bar"><span id="title"></span><span id="status">Read-only</span><span class="brand">Shared from ZumiBot</span></div>
<iframe id="app" title="Shared app" sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox" src="${MINIAPP_FRAME_PATH}"></iframe>
<script type="application/json" id="zumi-share">${cfg}</script>
<script nonce="${o.nonce}">${SHELL_SCRIPT}</script>
</body></html>`
}

function gone(req: IncomingMessage, res: ServerResponse): void {
  const body = Buffer.from(GONE, 'utf8')
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': body.length, ...COMMON })
  res.end(req.method === 'HEAD' ? undefined : body)
}

/**
 * /share/app/<token> and /share/app/<token>/data, before the gate: the token is the only key. A bad or locked-out lookup
 * answers the chat share's 404, so nothing tells which.
 */
export async function serveMiniAppShare(
  req: IncomingMessage,
  res: ServerResponse,
  src: MiniAppShareSource,
  parsed: { token: string; sub: '' | 'data' } | null,
  limiter: Limiter
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Length': 0, ...COMMON })
    res.end()
    return
  }
  const ip = clientIp(req)
  // Before the lookup, so a limited address cannot test one more guess, not even the right one.
  if (!limiter.check(ip).allowed) return gone(req, res)
  if (parsed === null) {
    limiter.fail(ip)
    return gone(req, res)
  }
  if (parsed.sub === 'data') {
    const feed = await src.data(parsed.token)
    if (feed === undefined) {
      // A paused live link answers the same 404 but is no wrong guess: only a token that names no link counts.
      if (!src.known(parsed.token)) limiter.fail(ip)
      return gone(req, res)
    }
    const body = Buffer.from(JSON.stringify(feed), 'utf8')
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, ...COMMON })
    res.end(req.method === 'HEAD' ? undefined : body)
    return
  }
  const doc = await src.doc(parsed.token)
  const hostNonce = doc === null ? null : docNonce(doc)
  if (doc === null || hostNonce === null) {
    if (!src.known(parsed.token)) limiter.fail(ip)
    return gone(req, res)
  }
  const nonce = randomBytes(16).toString('base64')
  const body = Buffer.from(shellPage({ title: src.title(parsed.token) ?? 'Shared app', doc, nonce, hostNonce }), 'utf8')
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': body.length,
    'Content-Security-Policy': cspFor(nonce),
    'X-Frame-Options': 'DENY',
    ...COMMON
  })
  res.end(req.method === 'HEAD' ? undefined : body)
}
