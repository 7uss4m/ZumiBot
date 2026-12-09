import { MINIAPP_CHANNEL, type MiniAppFormat } from '@zumibot/shared/miniApps'

export { MINIAPP_CHANNEL }
export const GESTURE_WINDOW_MS = 1000

export interface BuildMiniAppSrcDocOptions {
  format: MiniAppFormat
  code: string
  nonce: string
  reactRuntimeSource?: string
  tokens: Record<string, string>
  dark: boolean
}

const CLOSED_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none';"

const CSS_VAR_RE = /^--[A-Za-z0-9_-]+$/

/** Escapes closing `</script` tags (case-insensitive) so interpolated payloads cannot break out of inline `<script>` blocks. */
function escapeInlineScript(source: string): string {
  return source.replace(/<(\/script)/gi, '<\\$1')
}

function sanitizeCssValue(value: string): string {
  return value
    .replace(/<\/style/gi, '')
    .replace(/[;{}<>\r\n]/g, ' ')
    .trim()
}

function buildThemeStyle(tokens: Record<string, string>, dark: boolean): string {
  const vars: string[] = [`  color-scheme: ${dark ? 'dark' : 'light'};`]
  for (const [name, value] of Object.entries(tokens)) {
    if (!CSS_VAR_RE.test(name) || typeof value !== 'string') continue
    const clean = sanitizeCssValue(value)
    if (clean) vars.push(`  ${name}: ${clean};`)
  }
  return [
    ':root {',
    ...vars,
    '}',
    '*, *::before, *::after { box-sizing: border-box; }',
    'html, body {',
    '  margin: 0;',
    '  padding: 0;',
    '  background: var(--bg, transparent);',
    '  color: var(--fg, inherit);',
    '  font-family: var(--font-sans, system-ui, -apple-system, sans-serif);',
    '}',
    '.zumi-miniapp-error {',
    '  margin: 12px;',
    '  padding: 12px;',
    '  border-radius: 8px;',
    '  background: var(--error-bg, #fdecea);',
    '  color: var(--error, #c62828);',
    '  border: 1px solid var(--border, #e0e5ee);',
    '  white-space: pre-wrap;',
    '  word-break: break-word;',
    '  font-family: var(--font-mono, ui-monospace, monospace);',
    '  font-size: 12px;',
    '  line-height: 1.45;',
    '}'
  ].join('\n')
}

function buildBridgeScript(nonce: string): string {
  const channelLit = escapeInlineScript(JSON.stringify(MINIAPP_CHANNEL))
  const nonceLit = escapeInlineScript(JSON.stringify(nonce))
  return `(function () {
  if (document.currentScript && document.currentScript.parentNode) {
    document.currentScript.parentNode.removeChild(document.currentScript);
  }
  var CHANNEL = ${channelLit};
  var NONCE = ${nonceLit};
  var GESTURE_WINDOW_MS = ${GESTURE_WINDOW_MS};
  var CSS_VAR_RE = /^--[A-Za-z0-9_-]+$/;
  var dateNow = Date.now;
  var pending = new Map();
  var dataListeners = [];
  var nextId = 1;
  var lastGesture = -Infinity;

  function markGesture(e) {
    if (!e || !e.isTrusted) return;
    lastGesture = dateNow();
  }
  window.addEventListener('pointerdown', markGesture, { capture: true, passive: true });
  window.addEventListener('click', markGesture, { capture: true, passive: true });
  window.addEventListener('keydown', markGesture, { capture: true, passive: true });

  var channel = new MessageChannel();
  var port1 = channel.port1;
  var port1Post = port1.postMessage.bind(port1);
  var parentPost = window.parent.postMessage.bind(window.parent);

  function post(payload) {
    port1Post(payload);
  }

  function call(method, params) {
    var id = String(nextId++);
    var gesture = dateNow() - lastGesture <= GESTURE_WINDOW_MS;
    return new Promise(function (resolve, reject) {
      pending.set(id, { resolve: resolve, reject: reject });
      post({
        channel: CHANNEL,
        nonce: NONCE,
        id: id,
        method: method,
        params: params,
        gesture: gesture
      });
    });
  }

  function applyThemeUpdate(data) {
    var root = document.documentElement;
    if (!root) return;
    if (typeof data.dark === 'boolean') {
      var mode = data.dark ? 'dark' : 'light';
      root.setAttribute('data-theme', mode);
      root.style.colorScheme = mode;
    }
    if (data.tokens && typeof data.tokens === 'object') {
      var entries = Object.entries(data.tokens);
      for (var i = 0; i < entries.length; i++) {
        var key = entries[i][0];
        var val = entries[i][1];
        if (CSS_VAR_RE.test(key) && typeof val === 'string') {
          root.style.setProperty(key, val);
        }
      }
    }
  }

  port1.onmessage = function (event) {
    var data = event.data;
    if (!data || typeof data !== 'object') return;
    if (data.channel !== CHANNEL || data.nonce !== NONCE) return;
    if (data.type === 'zumi:theme') {
      applyThemeUpdate(data);
      return;
    }
    if (data.type === 'zumi:data') {
      var list = dataListeners.slice();
      for (var i = 0; i < list.length; i++) {
        try {
          list[i](data.data === undefined ? null : data.data);
        } catch (err) {
          reportError(err);
        }
      }
      return;
    }
    var key = data.id === undefined || data.id === null ? null : String(data.id);
    if (key === null || !pending.has(key)) return;
    var entry = pending.get(key);
    pending.delete(key);
    if (data.ok) {
      entry.resolve(data.result);
    } else {
      entry.reject(new Error(typeof data.error === 'string' && data.error ? data.error : 'Bridge request failed'));
    }
  };
  if (typeof port1.start === 'function') {
    port1.start();
  }

  parentPost({ channel: CHANNEL, nonce: NONCE, type: 'zumi:init' }, '*', [channel.port2]);

  var lastHeight = -1;
  function notifyResize() {
    var root = document.documentElement;
    var body = document.body;
    var h = Math.max(root ? root.scrollHeight : 0, body ? body.scrollHeight : 0);
    if (h > 0 && h !== lastHeight) {
      lastHeight = h;
      post({ channel: CHANNEL, nonce: NONCE, type: 'resize', height: h });
    }
  }
  if (typeof ResizeObserver === 'function' && document.documentElement) {
    var ro = new ResizeObserver(notifyResize);
    ro.observe(document.documentElement);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', notifyResize, { once: true });
  } else {
    notifyResize();
  }

  // Errors go to the host, which saves them for the agent (miniapps_get): the agent cannot see this frame.
  var lastReported = '';
  function reportError(err) {
    var text = err && err.stack ? String(err.stack) : String(err && err.message ? err.message : err);
    if (!text || text === lastReported) return;
    lastReported = text;
    post({ channel: CHANNEL, nonce: NONCE, type: 'error', message: text.slice(0, 2000) });
  }
  window.addEventListener('error', function (e) {
    reportError(e && e.error ? e.error : e && e.message ? e.message : 'Script error');
  });
  window.addEventListener('unhandledrejection', function (e) {
    reportError(e && e.reason !== undefined ? e.reason : 'Unhandled promise rejection');
  });

  var api = Object.freeze({
    state: Object.freeze({
      get: function (key) {
        return call('state.get', key === undefined ? {} : { key: key });
      },
      set: function (key, value) {
        return arguments.length >= 2
          ? call('state.set', { key: key, value: value })
          : call('state.set', { state: key });
      }
    }),
    data: Object.freeze({
      get: function () {
        return call('data.get', {});
      },
      onChange: function (cb) {
        if (typeof cb !== 'function') return function () {};
        dataListeners.push(cb);
        return function () {
          var idx = dataListeners.indexOf(cb);
          if (idx >= 0) dataListeners.splice(idx, 1);
        };
      }
    }),
    readFile: function (path) {
      var params = typeof path === 'string' ? { path: path } : path && typeof path === 'object' ? path : {};
      return call('readFile', params);
    },
    sendPrompt: function (arg) {
      var params = typeof arg === 'string' ? { prompt: arg } : arg && typeof arg === 'object' ? arg : {};
      return call('sendPrompt', params);
    },
    runWorkflow: function (arg) {
      var params = typeof arg === 'string' ? { workflow: arg } : arg && typeof arg === 'object' ? arg : {};
      return call('runWorkflow', params);
    },
    ask: function (arg) {
      var params = typeof arg === 'string' ? { prompt: arg } : arg && typeof arg === 'object' ? arg : {};
      return call('ask', params);
    }
  });

  Object.defineProperty(window, 'zumi', {
    value: api,
    configurable: false,
    writable: false
  });
})();`
}

function buildJsxMountScript(compiledCode: string): string {
  const safeCode = escapeInlineScript(compiledCode)
  return `(function () {
  var rootEl = document.getElementById('root');
  function tell(err) {
    try {
      window.dispatchEvent(new ErrorEvent('error', { error: err, message: String(err && err.message ? err.message : err) }));
    } catch (_e) {
      /* no ErrorEvent: nothing else to tell with */
    }
  }
  function showError(err) {
    tell(err);
    if (!rootEl) return;
    var pre = document.createElement('pre');
    pre.className = 'zumi-miniapp-error';
    pre.textContent = err && err.stack ? String(err.stack) : String(err && err.message ? err.message : err);
    rootEl.replaceChildren(pre);
  }
  try {
    var runtime = window.__ZUMI_REACT__;
    if (!runtime || !runtime.React || !runtime.ReactDOM || !runtime.jsxRuntime) {
      throw new Error('React runtime is not loaded');
    }
    var React = runtime.React;
    var ReactDOM = runtime.ReactDOM;
    var jsxRuntime = runtime.jsxRuntime;
    var exports = {};
    var module = { exports: exports };
    function require(id) {
      if (id === 'react') return React;
      if (id === 'react-dom' || id === 'react-dom/client') return ReactDOM;
      if (id === 'react/jsx-runtime') return jsxRuntime;
      throw new Error('Unsupported import "' + id + '" in sandboxed Mini-App');
    }
    (function (require, module, exports, React, ReactDOM) {
${safeCode}
    })(require, module, exports, React, ReactDOM);

    var Comp =
      (exports && exports.default) ||
      (module.exports && module.exports.default) ||
      (typeof module.exports === 'function' ? module.exports : null);
    if (!Comp || (typeof Comp !== 'function' && (typeof Comp !== 'object' || !('$$typeof' in Comp)))) {
      throw new Error('Mini-App must default-export a React component');
    }

    class ErrorBoundary extends React.Component {
      constructor(props) {
        super(props);
        this.state = { error: null };
      }
      static getDerivedStateFromError(error) {
        return { error: error };
      }
      componentDidCatch(error) {
        tell(error);
      }
      render() {
        if (this.state.error) {
          var err = this.state.error;
          var msg = err && err.message ? String(err.message) : String(err);
          return React.createElement('pre', { className: 'zumi-miniapp-error' }, msg);
        }
        return this.props.children;
      }
    }

    var root = ReactDOM.createRoot(rootEl);
    root.render(React.createElement(ErrorBoundary, null, React.createElement(Comp, null)));
  } catch (err) {
    showError(err);
  }
})();`
}

/** Builds a self-contained sandboxed `srcdoc` HTML document with closed CSP, theme tokens, and `window.zumi` bridge. */
export function buildMiniAppSrcDoc(opts: BuildMiniAppSrcDocOptions): string {
  const themeAttr = opts.dark ? 'dark' : 'light'
  const head = [
    '<meta charset="utf-8" />',
    `<meta http-equiv="Content-Security-Policy" content="${CLOSED_CSP}" />`,
    // Links open in a new tab: in the frame itself a site would refuse to be framed and leave it blank.
    '<base target="_blank" />',
    `<style id="zumi-theme">\n${buildThemeStyle(opts.tokens, opts.dark)}\n</style>`,
    `<script>\n${buildBridgeScript(opts.nonce)}\n</script>`
  ].join('\n')

  if (opts.format === 'html') {
    return `<!doctype html>
<html lang="en" data-theme="${themeAttr}">
<head>
${head}
</head>
<body>
${opts.code}
</body>
</html>`
  }

  const runtimeScript = `<script>\n${escapeInlineScript(opts.reactRuntimeSource ?? '')}\n</script>`
  const mountScript = `<script>\n${buildJsxMountScript(opts.code)}\n</script>`

  return `<!doctype html>
<html lang="en" data-theme="${themeAttr}">
<head>
${head}
</head>
<body>
<div id="root"></div>
${runtimeScript}
${mountScript}
</body>
</html>`
}
