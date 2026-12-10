// The page a window gets while this backend is still starting.
//
// On Dopame OS every window has a backend of its own (`backend.lifetime: "app"` is for host sessions only), started
// when the window opens and again on every page reload, and the window stays off the screen until its backend first
// answers. Loading upstream's server (the import of its Babel-built server.js) blocks the event loop for ~7 s in the
// Dopame OS guest, so the window would appear only ~10 s after it was opened. Instead this backend listens at once with
// this small page; the window shows it ~1 s after the open. The server steps aside (closes) before the blocking load,
// and Habitica (or the MongoDB setup page) then listens on the same port, as the setup page already hands over to
// Habitica. The page polls the backend and, as soon as something other than this page answers, loads the window's URL
// again with location.replace(): a plain navigation, which on Dopame OS keeps the backend (location.reload() would
// restart it, and the 7 s with it).
import { createServer, type Server } from 'node:http';

// Set on every answer of the starting server: the page keeps polling while it sees it.
export const STARTING_HEADER = 'x-habitica-starting';
export const POLL_MS = 500;

const STARTING_HEAD = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Habitica</title>
<style>
  :root { color-scheme: light dark; --accent: #6133b4; --muted: #6b6b80; }
  html, body { height: 100%; margin: 0; }
  body { display: flex; align-items: center; justify-content: center; text-align: center;
    font: 15px/1.6 system-ui, -apple-system, "Segoe UI", "Noto Sans CJK SC", "PingFang SC", sans-serif; }
  h1 { color: var(--accent); font-size: 1.5rem; margin: 0 0 0.4rem; }
  p { margin: 0.2rem 0; color: var(--muted); }
  .dots::after { content: ''; animation: dots 1.2s steps(4) infinite; }
  @keyframes dots { 0% { content: ''; } 25% { content: '.'; } 50% { content: '..'; } 75% { content: '...'; } }
</style>
</head>
<body>
<main role="status" aria-live="polite">
  <h1>Habitica</h1>
  <p lang="zh-CN">正在启动<span class="dots"></span>（通常不超过 10 秒）</p>
  <p lang="en">Starting (usually within 10 seconds)</p>
  <p id="slow" hidden>启动时间比平常长。如果一直停在这里，请关闭窗口再打开。<br>Starting takes longer than usual. If it stays here, close the window and open it again.</p>
  <p id="stuck" hidden>Habitica 已经启动，但没能自动进入。<br>Habitica has started but this page could not move on by itself.<br>
    <button id="go" type="button">进入 Habitica / Open Habitica</button></p>
</main>
<script>
  (function () {
    var started = Date.now();
    function go() { location.replace(location.href.split('#')[0]); }
    document.getElementById('go').onclick = go;
    // Moves on to the window's URL once something else answers. Should this page come back at once each time (moved on
    // less than 3 s before, three times in a row: a loop, not a reload or a new window, which take a backend start), it
    // stops and offers a button instead of loading again and again.
    function moveOn() {
      var key = 'habitica-starting-moves';
      var last = {};
      try { last = JSON.parse(sessionStorage.getItem(key) || '{}') || {}; } catch (e) {}
      var n = last.t && Date.now() - last.t < 3000 ? (last.n || 0) + 1 : 1;
      if (n > 3) { document.getElementById('stuck').hidden = false; return; }
      try { sessionStorage.setItem(key, JSON.stringify({ n: n, t: Date.now() })); } catch (e) {}
      go();
    }
    (function poll() {
      setTimeout(function () {
        if (Date.now() - started > 60000) document.getElementById('slow').hidden = false;
        // Not while an action is being answered on this page (see actionsScript).
        if (window.habiticaActionsPending && window.habiticaActionsPending() > 0) return poll();
        // The body is read too: an answer left unread can end as a rejection nobody handles when the page goes.
        fetch('/api/v4/status', { cache: 'no-store' }).then(function (r) {
          var starting = Boolean(r.headers.get('${STARTING_HEADER}'));
          return r.text().then(function () { return starting; }, function () { return starting; });
        }).then(function (starting) {
          if (starting) poll();
          else moveOn();
        }, poll);
      }, ${POLL_MS});
    })();
  })();
</script>
`;

// The app's actions on this page (see actionsScript). Without it an agent's call that starts the app (no window open)
// would reach this page, which has no handlers, and fail with no_handler after the runtime's 10 s.
const STARTING_TAIL = `</body>
</html>
`;

// The page side of the actions, answered here while Habitica starts: the client's own handlers (patch 0022's
// acdeActions.js, `handlers` its source, inlined: ES modules load only from the app's files), calling Habitica's API with
// the credentials the client keeps in localStorage. A call waits until Habitica answers (the page stays meanwhile),
// or answers habitica_not_running when the MongoDB setup page answers instead.
export function actionsScript(handlers: string): string {
  return `<script type="module">
${handlers}
let pending = 0;
window.habiticaActionsPending = () => pending;
function auth() {
  try {
    const s = JSON.parse(localStorage.getItem('habit-mobile-settings') || 'null');
    return s && s.auth && s.auth.apiId && s.auth.apiToken ? s.auth : null;
  } catch (e) { return null; }
}
// Resolves true once Habitica answers, false if the setup page answers instead.
async function habiticaUp() {
  for (;;) {
    try {
      const r = await fetch('/api/v4/status', { cache: 'no-store' });
      await r.text().catch(() => {});
      if (!r.headers.get('${STARTING_HEADER}')) return (r.headers.get('content-type') || '').includes('json');
    } catch (e) { /* not listening yet */ }
    await new Promise(resolve => setTimeout(resolve, ${POLL_MS}));
  }
}
// What axios gives the handlers: { data } of the answer's data, or an error with its response.
async function api(method, url, body) {
  const a = auth() || {};
  const r = await fetch(url, {
    method: method.toUpperCase(),
    headers: { 'content-type': 'application/json', 'x-client': 'habitica-web', 'x-api-user': a.apiId || '', 'x-api-key': a.apiToken || '' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(json.message || 'status ' + r.status), { response: { status: r.status, data: json } });
  return { data: json.data };
}
const answers = makeHandlers({ api, isSignedIn: () => Boolean(auth()) });
// A promise chain that handles its own end (no top-level await): nothing is left to reject when the page goes.
import('acde:actions').then(({ actions }) => {
  for (const name of ACTION_NAMES) {
    const registered = actions.handle(name, async args => {
      pending += 1;
      try {
        if (!(await habiticaUp())) {
          return { error: { code: 'habitica_not_running', message: 'Habitica has not started: it is waiting for MongoDB (see the Habitica window).' } };
        }
        return await answers[name](args);
      } finally {
        pending -= 1;
      }
    });
    if (registered && typeof registered.catch === 'function') registered.catch(() => {});
  }
}).catch(() => { /* not the Dopame OS page runtime: nothing to answer */ });
</script>
`;
}

// The starting page; with the client's action handlers' source, it answers the app's actions too.
export function startingHtml(handlers?: string): string {
  return STARTING_HEAD + (handlers ? actionsScript(handlers) : '') + STARTING_TAIL;
}

export const STARTING_HTML = startingHtml();

export interface Starting {
  server: Server;
  // Resolves once a page was answered (the window got something to show), or after waitMs.
  pageServed(waitMs: number): Promise<void>;
  // Stops listening and drops the open connections; resolves when the port is free again.
  close(): Promise<void>;
}

export function serveStarting(port: number | string = Number(process.env.PORT) || 3000, html = STARTING_HTML): Starting {
  let served = false;
  const waiters: (() => void)[] = [];
  const server = createServer((req, res) => {
    const page = req.method === 'GET' || req.method === 'HEAD';
    const body = page ? html : JSON.stringify({ success: false, error: 'Starting', message: 'Habitica is starting' });
    res.writeHead(page ? 200 : 503, {
      'content-type': page ? 'text/html; charset=utf-8' : 'application/json',
      'content-length': String(Buffer.byteLength(body)),
      'cache-control': 'no-store',
      connection: 'close',
      [STARTING_HEADER]: '1',
    });
    // The window has its page once the answer is sent (not merely started), so the server is not closed under it.
    if (page) {
      res.once('finish', () => {
        if (served) return;
        served = true;
        for (const wake of waiters.splice(0)) wake();
      });
    }
    res.end(req.method === 'HEAD' ? undefined : body);
  });
  server.listen(port);
  return {
    server,
    pageServed(waitMs) {
      if (served) return Promise.resolve();
      return new Promise(resolve => {
        const timer = setTimeout(resolve, waitMs);
        waiters.push(() => { clearTimeout(timer); resolve(); });
      });
    },
    close() {
      return new Promise(resolve => {
        if (!server.listening) return resolve();
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    },
  };
}
