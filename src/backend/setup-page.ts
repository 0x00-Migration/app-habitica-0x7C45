// The page shown instead of Habitica while no usable MongoDB is found. Every GET returns it; POST /__setup/retry
// probes again (optionally with a URI typed by the user) and answers { ok, reasonZh, reasonEn, detail }.
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { notRunningActionsScript, SETUP_NOT_RUNNING } from './actions';
import template from '../setup/index.html' with { type: 'text' };
import type { FailureReason, ProbeResult } from './mongo';
import { dataDir } from './paths';

const REASONS: Record<FailureReason, { zh: string; en: string }> = {
  unreachable: { zh: '连不上 MongoDB：没有安装，或者没有启动。', en: 'MongoDB is not reachable: not installed, or not running.' },
  'not-replica-set': {
    zh: 'MongoDB 在运行，但不是副本集（需要以 --replSet 启动）。',
    en: 'MongoDB is running but is not a replica set (it must be started with --replSet).',
  },
  'not-primary': {
    zh: 'MongoDB 是副本集成员，但不是主节点，不能写入。',
    en: 'MongoDB is a replica set member but not the primary, so it cannot accept writes.',
  },
  auth: { zh: 'MongoDB 拒绝登录：用户名、密码或权限不对。', en: 'MongoDB refused the login: wrong user name, password or permissions.' },
};

const MAX_BODY = 64 * 1024;

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
}

// A path as one shell word, for the copy-paste commands (a home directory with a space must not split the command).
export function shellQuote(s: string): string {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

// Never echo a password back into the page or the log.
export function redact(s: string): string {
  return s.replace(/(mongodb(?:\+srv)?:\/\/)[^@/\s]*@/g, '$1***@');
}

// True in a network namespace with no interface but lo: the Dopame OS window sandbox (acdes `network: proxy`). There
// the system's 127.0.0.1:27017 and /tmp/mongodb-27017.sock are out of reach even when mongod runs.
export function inSandbox(netDev = readNetDev()): boolean {
  if (!netDev) return false;
  const names = netDev.split('\n').slice(2).map(l => l.split(':')[0].trim()).filter(Boolean);
  return names.length > 0 && names.every(n => n === 'lo');
}

function readNetDev(): string | undefined {
  try {
    return readFileSync('/proc/net/dev', 'utf8');
  } catch {
    return undefined;
  }
}

const SANDBOX_ZH = '本窗口运行在 Dopame OS 的应用沙箱里：即使 mongod 正在运行，沙箱也连不到系统的 127.0.0.1:27017 和 /tmp/mongodb-27017.sock。'
  + '请按下面「怎么启动（Dopame OS）」重新启动 mongod，让它把套接字建在本应用的数据目录里；本页每 3 秒自动重试。';
const SANDBOX_EN = 'This window runs in a Dopame OS app sandbox: even with mongod running, the sandbox cannot reach the system\'s '
  + '127.0.0.1:27017 or /tmp/mongodb-27017.sock. Restart mongod as shown under "How to start it (Dopame OS)" so it puts its '
  + 'socket in this app\'s data directory; this page retries every 3 seconds.';

// dir: the app's data directory, where the page tells the user to put mongod's socket (--unixSocketPrefix).
export function renderSetup(result: ProbeResult, dir = dataDir(), sandboxed = inSandbox()): string {
  const reason = result.ok ? null : REASONS[result.reason];
  const why = sandboxed && !result.ok && result.reason === 'unreachable';
  return template
    .replaceAll('{{SANDBOX_ZH}}', () => (why ? `<br><span class="sandbox">${escapeHtml(SANDBOX_ZH)}</span>` : ''))
    .replaceAll('{{SANDBOX_EN}}', () => (why ? `<br><span class="sandbox">${escapeHtml(SANDBOX_EN)}</span>` : ''))
    .replaceAll('{{DATA_DIR_SH}}', () => escapeHtml(shellQuote(dir)))
    .replaceAll('{{DATA_DIR}}', () => escapeHtml(dir))
    .replaceAll('{{REASON_ZH}}', () => escapeHtml(reason?.zh ?? ''))
    .replaceAll('{{REASON_EN}}', () => escapeHtml(reason?.en ?? ''))
    .replaceAll('{{DETAIL}}', () => escapeHtml(result.ok ? '' : redact(result.detail)))
    // While this page shows, the app's actions (acde.config.jsonc) answer with a clean error instead of no_handler.
    .replaceAll('{{ACTIONS_SCRIPT}}', () => notRunningActionsScript(SETUP_NOT_RUNNING));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => {
      body += chunk;
      if (body.length > MAX_BODY) reject(new Error('body too large'));
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

function send(res: ServerResponse, status: number, type: string, body: string) {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(body);
}

// After a successful retry: the "ok" answer is sent, the setup server stops listening and closes its connections,
// and only once it has fully closed (so the port, or the runtime's unix socket, is free again) onRecovered runs with
// the working URI, to start Habitica in this same process on the same port.
export function serveSetup(
  result: ProbeResult,
  onRetry: (uri?: string) => Promise<ProbeResult>,
  onRecovered: (uri: string) => void | Promise<void>,
): Server {
  let current = result;
  let busy = false;
  let recovering = false;
  const server = createServer(async (req, res) => {
    const path = new URL(req.url ?? '/', 'http://local').pathname;
    if (req.method === 'POST' && path === '/__setup/retry') {
      if (recovering) return send(res, 200, 'application/json', JSON.stringify({ ok: true }));
      if (busy) return send(res, 409, 'application/json', JSON.stringify({
        ok: false, reasonZh: '另一个窗口正在重试，请稍候。', reasonEn: 'Another window is retrying; please wait.',
        detail: 'retry in progress',
      }));
      busy = true;
      try {
        let uri: string | undefined;
        const raw = await readBody(req);
        if (raw.trim()) {
          const parsed = JSON.parse(raw);
          if (typeof parsed?.uri === 'string' && parsed.uri.trim()) uri = parsed.uri.trim();
        }
        current = await onRetry(uri);
        const answer = current.ok
          ? { ok: true }
          : { ok: false, reason: current.reason, reasonZh: REASONS[current.reason].zh, reasonEn: REASONS[current.reason].en,
            detail: redact(current.detail) };
        if (current.ok) {
          recovering = true;
          const { uri: working } = current;
          res.setHeader('connection', 'close');
          res.on('finish', () => setTimeout(() => {
            server.close(() => {
              console.log('[habitica] MongoDB ready; setup page closed, starting Habitica');
              void onRecovered(working);
            });
            server.closeAllConnections?.(); // keep-alive connections from the page would hold the close forever
          }, 50));
        }
        send(res, 200, 'application/json', JSON.stringify(answer));
      } catch (e) {
        send(res, 400, 'application/json', JSON.stringify({ ok: false, detail: e instanceof Error ? e.message : String(e) }));
      } finally {
        busy = false;
      }
      return;
    }
    if (req.method === 'GET' || req.method === 'HEAD') return send(res, 200, 'text/html; charset=utf-8', renderSetup(current));
    send(res, 405, 'text/plain', 'method not allowed');
  });
  server.listen(Number(process.env.PORT) || 3000, () => {
    console.log(`[habitica] MongoDB not ready (${result.ok ? 'ok' : result.reason}); serving the setup page`);
  });
  return server;
}
