import { describe, expect, test } from 'bun:test';
import { createServer } from 'node:net';
import { redact, renderSetup, serveSetup } from '../src/backend/setup-page';
import type { ProbeResult } from '../src/backend/mongo';

describe('setup page', () => {
  test('names the problem in Chinese then English, escaped and without passwords', () => {
    const html = renderSetup({ ok: false, reason: 'not-replica-set', detail: '<b> mongodb://admin:hunter2@h:1/x' });
    expect(html.indexOf('不是副本集')).toBeGreaterThan(0);
    expect(html.indexOf('is not a replica set')).toBeGreaterThan(html.indexOf('不是副本集'));
    expect(html).not.toContain('hunter2');
    expect(html).not.toContain('<b>');
    expect(html).toContain('rs.initiate(');
    expect(html).toMatch(/<label for="mongo-uri">/);
    expect(html).toMatch(/<input id="mongo-uri"/);
    expect(html).toMatch(/<button id="retry" type="submit">重试 \/ Retry<\/button>/);
    expect(html).not.toMatch(/<(script|link|img)[^>]+(src|href)=/); // no external resources
    expect(html).not.toContain('{{');
  });

  test('a $& or $\' in the error detail is shown literally', () => {
    const html = renderSetup({ ok: false, reason: 'unreachable', detail: "cost $& and $' and $`" });
    expect(html).toContain("cost $&#38; and $&#39; and $`");
    expect(html).not.toContain('{{');
  });

  test('a second retry while one runs gets a 409 with the same answer shape', async () => {
    const srv = createServer();
    await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as { port: number }).port;
    await new Promise(r => srv.close(r));
    process.env.PORT = String(port);
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const fail: ProbeResult = { ok: false, reason: 'unreachable', detail: 'x' };
    const server = serveSetup(fail, async () => { await gate; return fail; }, () => {});
    await Bun.sleep(100);
    const url = `http://127.0.0.1:${port}/__setup/retry`;
    const first = fetch(url, { method: 'POST', body: '{}' });
    await Bun.sleep(50);
    const second = await fetch(url, { method: 'POST', body: '{}' });
    expect(second.status).toBe(409);
    const body = await second.json();
    expect(body.ok).toBe(false);
    expect(body.reasonZh).toBeString();
    expect(body.reasonEn).toBeString();
    expect(body.detail).toBe('retry in progress');
    release();
    await first;
    server.closeAllConnections();
    await new Promise(r => server.close(r));
  });

  test('redact hides credentials', () => {
    expect(redact('mongodb://u:p@h:1/x and mongodb+srv://a@b/c')).toBe('mongodb://***@h:1/x and mongodb+srv://***@b/c');
  });

  test('serves the page on every GET; after a successful retry it frees the port, then hands over', async () => {
    const srv = createServer();
    await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as { port: number }).port;
    await new Promise(r => srv.close(r));
    process.env.PORT = String(port);

    const seen: (string | undefined)[] = [];
    let answer: ProbeResult = { ok: false, reason: 'unreachable', detail: 'nope' };
    let recovered!: (uri: string) => void;
    const recoveredP = new Promise<string>(r => { recovered = r; });
    serveSetup(answer, async uri => { seen.push(uri); return answer; }, uri => recovered(uri));
    await Bun.sleep(100);
    const base = `http://127.0.0.1:${port}`;

    for (const path of ['/', '/api/v4/status', '/anything']) {
      const r = await fetch(base + path);
      expect(r.status).toBe(200);
      expect(await r.text()).toContain('MongoDB 7.0');
    }
    const fail = await (await fetch(`${base}/__setup/retry`, { method: 'POST', body: '{}' })).json();
    expect(fail).toMatchObject({ ok: false, reason: 'unreachable', detail: 'nope' });

    answer = { ok: true, uri: 'mongodb://h/habitica' };
    const ok = await (await fetch(`${base}/__setup/retry`, { method: 'POST', body: JSON.stringify({ uri: ' mongodb://h ' }) })).json();
    expect(ok).toEqual({ ok: true });
    // onRecovered gets the working URI only after the setup server has let go of the port
    expect(await recoveredP).toBe('mongodb://h/habitica');
    expect(seen).toEqual([undefined, 'mongodb://h']);
    const again = createServer();
    await new Promise<void>((resolve, reject) => { again.once('error', reject); again.listen(port, '127.0.0.1', resolve); });
    await new Promise(r => again.close(r));
  });
});
