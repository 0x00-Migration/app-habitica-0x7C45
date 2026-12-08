// Habitica's art (sprites, backgrounds, sounds) lives in a public S3 bucket and is not shipped with the app. The
// Dopame OS page runtime's loader for images, CSS images and sounds from other hosts ends a response only when the
// server closes the connection, so loads from the bucket hang or fail ("A payload reached EOF, but is not complete";
// docs/superpowers/notes/2026-12-04-runtime-compat.md). Patch 0011 makes the built client ask for
// /habitica-assets/<path> instead, and this backend streams https://habitica-assets.s3.amazonaws.com/<path> to the
// page. Nothing is kept: no cache, no file; every load goes to the bucket.
import type { IncomingMessage, ServerResponse } from 'node:http';

export const ART_PREFIX = '/habitica-assets/';
export const ART_ORIGIN = 'https://habitica-assets.s3.amazonaws.com/';

// How long one art response may take, from the request to the bucket to its last byte (art is a few kB).
const UPSTREAM_TIMEOUT_MS = 30_000;

// Request headers passed on to the bucket (revalidation), and response headers passed back to the page.
const FORWARD_REQUEST = ['if-none-match', 'if-modified-since'];
const FORWARD_RESPONSE = ['content-type', 'content-length', 'etag', 'last-modified', 'cache-control'];

// The bucket URL for a request path, or null when the path is not an art path. Only plain object keys: letters,
// digits and _ - . / and percent escapes; no "..", no empty segment, no query (the client never adds one; a cache
// buster would only bypass caches).
export function artUrl(path: string): string | null {
  if (!path.startsWith(ART_PREFIX)) return null;
  const key = path.slice(ART_PREFIX.length).split('?')[0];
  if (!key || !/^[A-Za-z0-9_.%\/-]+$/.test(key)) return null;
  if (key.split('/').some(seg => seg === '' || seg === '.' || seg === '..')) return null;
  if (/%2f|%2e|%5c/i.test(key)) return null;
  return ART_ORIGIN + key;
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

// Answers an art request: true when the request was one (and is now being answered), false to leave it to the next
// handler.
export function handleArt(req: IncomingMessage, res: ServerResponse, fetchImpl: Fetch = fetch): boolean {
  const url = artUrl(req.url ?? '');
  if (url === null) {
    if ((req.url ?? '').startsWith(ART_PREFIX)) {
      res.writeHead(404, { 'content-length': '0' }).end();
      return true;
    }
    return false;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { allow: 'GET, HEAD', 'content-length': '0' }).end();
    return true;
  }
  void streamArt(req, res, url, fetchImpl);
  return true;
}

async function streamArt(req: IncomingMessage, res: ServerResponse, url: string, fetchImpl: Fetch) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(new Error('timeout')), UPSTREAM_TIMEOUT_MS);
  // The page went away (navigation, closed window): stop reading from the bucket.
  res.on('close', () => { if (!res.writableFinished) abort.abort(new Error('client closed')); });
  const headers: Record<string, string> = {};
  for (const name of FORWARD_REQUEST) {
    const v = req.headers[name];
    if (typeof v === 'string') headers[name] = v;
  }
  try {
    // redirect: 'error': only the bucket's own answer is passed on, never one from a host it redirects to.
    const init: RequestInit = { method: req.method, headers, signal: abort.signal, redirect: 'error' };
    let upstream: Response;
    try {
      upstream = await fetchImpl(url, init);
    } catch (error) {
      // A kept-alive connection to the bucket that was closed meanwhile fails at once (ECONNRESET): one retry on a
      // new connection. GET and HEAD are safe to repeat.
      if (abort.signal.aborted) throw error;
      upstream = await fetchImpl(url, init);
    }
    const out: Record<string, string> = {};
    for (const name of FORWARD_RESPONSE) {
      const v = upstream.headers.get(name);
      if (v !== null) out[name] = v;
    }
    // fetch decodes a compressed body; its length then is not the header's.
    if (upstream.headers.get('content-encoding')) delete out['content-length'];
    // 403 is what the bucket answers for a key that does not exist.
    const status = upstream.status === 403 ? 404 : upstream.status;
    if (status >= 400) {
      // The bucket's error body is not passed on: the page gets an empty answer that says so (a Content-Length of
      // the bucket's body with no bytes would leave the page's loader waiting for them).
      await upstream.body?.cancel().catch(() => {});
      res.writeHead(status, { 'content-length': '0' }).end();
      return;
    }
    // A 304 has no body; its validators stay, a length does not.
    if (status === 304) delete out['content-length'];
    res.writeHead(status, out);
    if (req.method === 'HEAD' || !upstream.body || status === 304) {
      await upstream.body?.cancel().catch(() => {});
      res.end();
      return;
    }
    for await (const chunk of upstream.body as unknown as AsyncIterable<Uint8Array>) {
      if (res.destroyed) break;
      if (!res.write(chunk)) await new Promise<void>(r => { res.once('drain', r); res.once('close', r); });
    }
    res.end();
  } catch (error) {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    if (abort.signal.aborted && (abort.signal.reason as Error | undefined)?.message === 'client closed') return;
    const timedOut = abort.signal.aborted;
    res.writeHead(timedOut ? 504 : 502, { 'content-length': '0' }).end();
    console.log(`[habitica] art ${url}: ${timedOut ? 'timed out' : (error as Error).message}`);
  } finally {
    clearTimeout(timer);
  }
}

// What interceptRequests needs of an http.Server.
interface RequestEmitter {
  listeners(event: 'request'): Function[];
  removeAllListeners(event: 'request'): unknown;
  on(event: 'request', listener: (req: IncomingMessage, res: ServerResponse) => void): unknown;
}

// Puts `handle` in front of a server's own request handlers (upstream's Express app): requests it takes are not
// passed on.
export function interceptRequests(
  server: RequestEmitter,
  handle: (req: IncomingMessage, res: ServerResponse) => boolean,
): void {
  const own = server.listeners('request');
  server.removeAllListeners('request');
  server.on('request', (req, res) => {
    if (handle(req, res)) return;
    for (const listener of own) listener.call(server, req, res);
  });
}
