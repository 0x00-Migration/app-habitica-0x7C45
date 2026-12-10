// While Habitica runs but its MongoDB connection is down (MongoDB stopped after the app started), a window that loads
// the page gets this short notice instead of Habitica's client. The client would show its loading screen forever:
// its first requests (/api/v4/i18n/core, /api/v4/user …) fail after the server-selection timeout and its error
// notices stay hidden behind that screen. The notice loads the page again every few seconds, so the window becomes
// Habitica again as soon as MongoDB is back; nothing restarts. It navigates with location.replace(), never
// location.reload(): on Dopame OS a reload restarts the window's backend. Pages already open keep running and show Habitica's own error
// notice on each failed action.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { notRunningActionsScript, OFFLINE_NOT_RUNNING } from './actions';

export const RELOAD_MS = 5000;

export const OFFLINE_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Habitica：与 MongoDB 的连接中断 / MongoDB connection lost</title>
<style>
  :root { color-scheme: light dark; --accent: #6133b4; --muted: #6b6b80; }
  body { font: 15px/1.6 system-ui, -apple-system, "Segoe UI", "Noto Sans CJK SC", "PingFang SC", sans-serif;
    max-width: 40rem; margin: 0 auto; padding: 2rem 1.25rem; }
  h1 { color: var(--accent); font-size: 1.4rem; margin: 0 0 0.5rem; }
  p { margin: 0.4rem 0; }
  .muted { color: var(--muted); }
  button { margin-top: 1rem; padding: 0.5rem 1.4rem; font: inherit; font-weight: 600; color: #fff;
    background: var(--accent); border: 0; border-radius: 4px; cursor: pointer; }
</style>
</head>
<body>
<main>
  <h1>Habitica 暂时连不上 MongoDB</h1>
  <p>Habitica 已在运行，但它的 MongoDB 停止了或连不上。数据没有丢：MongoDB 恢复后这里会自动回到 Habitica（每 ${RELOAD_MS / 1000} 秒重试一次）。</p>
  <p lang="en" class="muted">Habitica is running, but its MongoDB stopped or cannot be reached. No data is lost: this
    window returns to Habitica by itself once MongoDB is back (it retries every ${RELOAD_MS / 1000} seconds).</p>
  <button id="retry" type="button" onclick="location.replace(location.href.split('#')[0])">重试 / Retry</button>
</main>
<script>setTimeout(function () { location.replace(location.href.split('#')[0]); }, ${RELOAD_MS});</script>
${notRunningActionsScript(OFFLINE_NOT_RUNNING)}
</body>
</html>
`;

// A request for the page itself (the window's entry, a reload, a client route), not for the API or the art.
export function isPageRequest(req: IncomingMessage): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const path = (req.url ?? '/').split('?')[0];
  if (path.startsWith('/api/') || path.startsWith('/habitica-assets/')) return false;
  return path === '/' || (req.headers.accept ?? '').includes('text/html');
}

// Answers a page request with the notice while `connected()` is false; leaves everything else to Habitica.
export function handleOffline(req: IncomingMessage, res: ServerResponse, connected: () => boolean): boolean {
  if (connected() || !isPageRequest(req)) return false;
  // 200, as the setup page: the runtime shows the entry page it gets, and this one is a page to show.
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'content-length': String(Buffer.byteLength(OFFLINE_HTML)),
    'cache-control': 'no-store',
  });
  res.end(req.method === 'HEAD' ? undefined : OFFLINE_HTML);
  return true;
}
