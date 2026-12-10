import { describe, expect, test } from 'bun:test';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { actionsScript, serveStarting, startingHtml, STARTING_HEADER, STARTING_HTML } from '../src/backend/starting-page';

// patch 0022's handlers (bun install applies the patches), as the backend ships them.
const HANDLERS = readFileSync(resolve(import.meta.dir, '..', 'upstream/website/client/src/libs/acdeActions.js'), 'utf8');

async function freePort(): Promise<number> {
  const srv = createNetServer();
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as { port: number }).port;
  await new Promise(r => srv.close(r));
  return port;
}

describe('starting page', () => {
  test('the page polls and navigates with location.replace, never location.reload', () => {
    expect(STARTING_HTML).toContain(`r.headers.get('${STARTING_HEADER}')`);
    expect(STARTING_HTML).toContain('location.replace(');
    expect(STARTING_HTML).not.toContain('location.reload'); // on Dopame OS a reload restarts the backend
    expect(STARTING_HTML).not.toMatch(/<(script|link|img)[^>]+(src|href)=/); // no external resources
  });

  test('moves on, but stops and offers a button when it comes back at once three times in a row', async () => {
    const script = STARTING_HTML.match(/<script>([\s\S]*?)<\/script>/)![1];
    const els: Record<string, any> = { slow: { hidden: true }, stuck: { hidden: true }, go: {} };
    const store: Record<string, string> = {};
    let replaced = 0;
    const env = {
      document: { getElementById: (id: string) => els[id] },
      sessionStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } },
      location: { href: 'http://127.0.0.1:3000/#/tasks', replace: () => { replaced += 1; } },
      fetch: async () => new Response('{}'), // something other than the starting server answers
      setTimeout: (fn: () => void) => fn(),
      window: {},
    };
    // Each run is the page loaded again (the same page came back after each move).
    for (let i = 0; i < 4; i += 1) {
      new Function(...Object.keys(env), script)(...Object.values(env));
      await Bun.sleep(5);
    }
    expect(replaced).toBe(3);
    expect(els.stuck.hidden).toBe(false);
    expect(els.slow.hidden).toBe(true);
    // Coming back later (a reload, a new window: a backend start in between) is no loop.
    store['habitica-starting-moves'] = JSON.stringify({ n: 3, t: Date.now() - 5000 });
    els.stuck.hidden = true;
    new Function(...Object.keys(env), script)(...Object.values(env));
    await Bun.sleep(5);
    expect(replaced).toBe(4);
    expect(els.stuck.hidden).toBe(true);
  });

  test('answers at once, says when the page was served, and frees the port on close', async () => {
    const port = await freePort();
    const starting = serveStarting(port);
    await new Promise(r => starting.server.once('listening', r));
    let served = false;
    const waiting = starting.pageServed(10_000).then(() => { served = true; });
    await Bun.sleep(20);
    expect(served).toBe(false);

    const page = await fetch(`http://127.0.0.1:${port}/`);
    expect(page.status).toBe(200);
    expect(page.headers.get(STARTING_HEADER)).toBe('1');
    expect(page.headers.get('cache-control')).toBe('no-store');
    expect(await page.text()).toBe(STARTING_HTML);
    await waiting;
    expect(served).toBe(true);

    // The page's poll of the API (and any other request) is told Habitica is not there yet.
    const api = await fetch(`http://127.0.0.1:${port}/api/v4/user`, { method: 'POST' });
    expect(api.status).toBe(503);
    expect(api.headers.get(STARTING_HEADER)).toBe('1');
    await api.text();

    await starting.close();
    // The next server (Habitica, or the setup page) can listen on the same port.
    const next = createServer((_, res) => res.end('next'));
    await new Promise<void>(r => next.listen(port, r));
    expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe('next');
    await new Promise(r => next.close(r));
  });

  test('pageServed gives up after its wait when no window asks', async () => {
    const port = await freePort();
    const starting = serveStarting(port);
    const t0 = Date.now();
    await starting.pageServed(150);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(140);
    await starting.close();
  });

  test('with the handlers, the page also answers the actions, waiting for Habitica first', async () => {
    const html = startingHtml(HANDLERS);
    expect(html).toContain('<script type="module">');
    expect(html).toContain('makeHandlers');
    expect(html.indexOf('</script>')).toBeGreaterThan(0);
    // The script, run as the page would, with a fake acde:actions, localStorage and fetch.
    const code = actionsScript(HANDLERS).replace(/^<script type="module">|<\/script>\s*$/g, '')
      .replace("import('acde:actions')", 'Promise.resolve(globalThis.fakeActions)');
    const handlers: Record<string, (args: unknown) => Promise<any>> = {};
    let up = false;
    const calls: string[] = [];
    const saved = { fetch: globalThis.fetch, window: (globalThis as any).window, localStorage: (globalThis as any).localStorage };
    Object.assign(globalThis, {
      window: globalThis,
      fakeActions: { actions: { handle: (name: string, fn: (args: unknown) => Promise<any>) => { handlers[name] = fn; } } },
      localStorage: { getItem: () => JSON.stringify({ auth: { apiId: 'u1', apiToken: 't1' } }) },
      fetch: async (url: string, init?: { method?: string; headers?: Record<string, string> }) => {
        if (url === '/api/v4/status') {
          return up ? new Response('{"success":true}', { headers: { 'content-type': 'application/json' } })
            : new Response('starting', { headers: { [STARTING_HEADER]: '1' } });
        }
        calls.push(`${init?.method} ${url} ${init?.headers?.['x-api-user']}`);
        return new Response(JSON.stringify({ success: true, data: { auth: { local: { username: 'alice' } }, stats: { lvl: 4, gp: 7 }, party: {} } }),
          { headers: { 'content-type': 'application/json' } });
      },
    });
    const file = join(mkdtempSync(join(tmpdir(), 'starting-')), 'actions.mjs');
    writeFileSync(file, code);
    try {
      await runActions(file);
    } finally {
      Object.assign(globalThis, saved);
    }

    async function runActions(path: string) {
      await import(path);
      await Bun.sleep(10); // the registration runs once acde:actions is imported
      expect(Object.keys(handlers).sort()).toContain('get_stats');
      const answer = handlers.get_stats({});
      await Bun.sleep(700);
      expect((globalThis as any).habiticaActionsPending()).toBe(1); // the page waits with its reload meanwhile
      expect(calls).toEqual([]);
      up = true;
      expect(await answer).toMatchObject({ ok: true, output: { username: 'alice', level: 4, gold: 7, inParty: false } });
      expect(calls).toEqual(['GET /api/v4/user u1']);
      expect((globalThis as any).habiticaActionsPending()).toBe(0);
    }
  });
});
