import { describe, expect, test } from 'bun:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleOffline, isPageRequest } from '../src/backend/offline-page';

function req(url: string, method = 'GET', accept?: string): IncomingMessage {
  return { url, method, headers: accept ? { accept } : {} } as unknown as IncomingMessage;
}

function res() {
  const out = { status: 0, headers: {} as Record<string, string>, body: undefined as string | undefined, ended: false };
  const r = {
    writeHead(status: number, headers: Record<string, string>) {
      out.status = status;
      out.headers = headers;
      return r;
    },
    end(body?: string) {
      out.body = body;
      out.ended = true;
    },
  };
  return { r: r as unknown as ServerResponse, out };
}

describe('offline page', () => {
  test('page requests: the entry, and HTML navigations; never the API or the art', () => {
    expect(isPageRequest(req('/'))).toBe(true);
    expect(isPageRequest(req('/?x=1'))).toBe(true);
    expect(isPageRequest(req('/user/settings/general', 'GET', 'text/html,application/xhtml+xml'))).toBe(true);
    expect(isPageRequest(req('/user/settings/general'))).toBe(false);
    expect(isPageRequest(req('/api/v4/user', 'GET', 'text/html'))).toBe(false);
    expect(isPageRequest(req('/habitica-assets/a.png', 'GET', 'text/html'))).toBe(false);
    expect(isPageRequest(req('/', 'POST'))).toBe(false);
  });

  test('connected: leaves every request to Habitica', () => {
    const { r, out } = res();
    expect(handleOffline(req('/'), r, () => true)).toBe(false);
    expect(out.ended).toBe(false);
  });

  test('disconnected: answers the page with the bilingual notice that reloads itself', () => {
    const { r, out } = res();
    expect(handleOffline(req('/'), r, () => false)).toBe(true);
    expect(out.status).toBe(200);
    expect(out.headers['cache-control']).toBe('no-store');
    expect(out.body).toContain('Habitica 暂时连不上 MongoDB');
    expect(out.body).toContain('MongoDB stopped or cannot be reached');
    expect(out.body).toContain('location.replace(');
    expect(out.body).not.toContain('location.reload'); // on Dopame OS a reload restarts the backend
    expect(Number(out.headers['content-length'])).toBe(Buffer.byteLength(out.body!));
    expect(out.body).not.toMatch(/<(script|link|img)[^>]+(src|href)=/); // no external resources
    // The actions still answer, with a clean error: Habitica is running, but MongoDB is down.
    expect(out.body).toContain('acde:actions');
    expect(out.body).toContain('habitica_not_running');
  });

  test('disconnected: API requests still go to Habitica (which answers them with its own error)', () => {
    const { r, out } = res();
    expect(handleOffline(req('/api/v3/user'), r, () => false)).toBe(false);
    expect(out.ended).toBe(false);
  });

  test('HEAD gets the headers only', () => {
    const { r, out } = res();
    expect(handleOffline(req('/', 'HEAD'), r, () => false)).toBe(true);
    expect(out.body).toBeUndefined();
  });
});
