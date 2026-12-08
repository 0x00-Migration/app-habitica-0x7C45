import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { artUrl, handleArt, interceptRequests } from '../src/backend/art-proxy';

describe('artUrl', () => {
  test('maps art paths to the bucket', () => {
    expect(artUrl('/habitica-assets/mobileApp/images/shop_potion.png'))
      .toBe('https://habitica-assets.s3.amazonaws.com/mobileApp/images/shop_potion.png');
    expect(artUrl('/habitica-assets/mobileApp/sounds/danielTheBard/Chat.ogg'))
      .toBe('https://habitica-assets.s3.amazonaws.com/mobileApp/sounds/danielTheBard/Chat.ogg');
    expect(artUrl('/habitica-assets/a/b.png?x=1')).toBe('https://habitica-assets.s3.amazonaws.com/a/b.png');
  });

  test('refuses other paths and odd keys', () => {
    expect(artUrl('/api/v4/user')).toBeNull();
    expect(artUrl('/habitica-assets/')).toBeNull();
    expect(artUrl('/habitica-assets/../x')).toBeNull();
    expect(artUrl('/habitica-assets/a//b.png')).toBeNull();
    expect(artUrl('/habitica-assets/a%2f..%2fb')).toBeNull();
    expect(artUrl('/habitica-assets/a b.png')).toBeNull();
    expect(artUrl('/habitica-assets/@evil.com/x')).toBeNull();
  });
});

describe('handleArt behind interceptRequests', () => {
  let server: Server;
  let base: string;
  const seen: { url: string; init: RequestInit }[] = [];
  let answer: () => Response = () => new Response('png-bytes', { headers: { 'content-type': 'image/png', etag: '"e"' } });

  beforeAll(async () => {
    server = createServer((_req, res) => res.end('upstream'));
    const fakeFetch = async (url: string, init: RequestInit) => { seen.push({ url, init }); return answer(); };
    interceptRequests(server, (req, res) => handleArt(req, res, fakeFetch));
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => { server.close(); });

  test('streams the bucket response with its type and etag', async () => {
    const r = await fetch(`${base}/habitica-assets/mobileApp/images/x.png`, { headers: { 'if-none-match': '"old"' } });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe('image/png');
    expect(r.headers.get('etag')).toBe('"e"');
    expect(await r.text()).toBe('png-bytes');
    const last = seen.at(-1)!;
    expect(last.url).toBe('https://habitica-assets.s3.amazonaws.com/mobileApp/images/x.png');
    expect((last.init.headers as Record<string, string>)['if-none-match']).toBe('"old"');
  });

  test('other requests reach the server\'s own handler', async () => {
    const r = await fetch(`${base}/api/v4/status`);
    expect(await r.text()).toBe('upstream');
  });

  test('a bad art path is 404 without asking the bucket', async () => {
    const before = seen.length;
    const r = await fetch(`${base}/habitica-assets/a%2f..%2fb`);
    expect(r.status).toBe(404);
    expect(seen.length).toBe(before);
  });

  test('a missing key (bucket 403) is 404; a network failure is 502', async () => {
    answer = () => new Response('<Error/>', { status: 403 });
    expect((await fetch(`${base}/habitica-assets/none.png`)).status).toBe(404);
    answer = () => { throw new Error('offline'); };
    expect((await fetch(`${base}/habitica-assets/none.png`)).status).toBe(502);
  });

  test('a reset connection is retried once', async () => {
    let calls = 0;
    answer = () => {
      calls += 1;
      if (calls === 1) throw new Error('ECONNRESET');
      return new Response('again', { headers: { 'content-type': 'image/png' } });
    };
    const r = await fetch(`${base}/habitica-assets/x.png`);
    expect(r.status).toBe(200);
    expect(await r.text()).toBe('again');
    expect(calls).toBe(2);
  });

  test('only GET and HEAD', async () => {
    expect((await fetch(`${base}/habitica-assets/x.png`, { method: 'POST' })).status).toBe(405);
  });
});
