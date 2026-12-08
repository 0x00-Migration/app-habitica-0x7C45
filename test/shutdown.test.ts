import { describe, expect, test } from 'bun:test';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { closeServer, isClosedClientError, makeShutdown } from '../src/backend/shutdown';

describe('closeServer', () => {
  test('waits for a request in flight, then resolves drained', async () => {
    let finished = false;
    const server = createServer((_req, res) => setTimeout(() => { finished = true; res.end('ok'); }, 150));
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    const answer = new Promise<string>((resolve, reject) => {
      request({ port, host: '127.0.0.1', path: '/' }, res => {
        let body = '';
        res.on('data', c => { body += c; });
        res.on('end', () => resolve(body));
      }).on('error', reject).end();
    });
    await new Promise(r => setTimeout(r, 30)); // the request has arrived
    const result = await closeServer(server, 2000);
    expect(result).toBe('drained');
    expect(finished).toBe(true);
    expect(await answer).toBe('ok');
  });

  test('cuts connections still busy after the grace period', async () => {
    const server = createServer(() => { /* never answers */ });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    const failed = new Promise<boolean>(resolve => {
      request({ port, host: '127.0.0.1', path: '/' }, () => resolve(false)).on('error', () => resolve(true)).end();
    });
    await new Promise(r => setTimeout(r, 30));
    const started = Date.now();
    expect(await closeServer(server, 100)).toBe('cut');
    expect(Date.now() - started).toBeLessThan(1000);
    expect(await failed).toBe(true);
  });
});

describe('isClosedClientError', () => {
  test('recognizes the errors of a closed MongoDB client', () => {
    expect(isClosedClientError(Object.assign(new Error('Operation interrupted because client was closed'), { name: 'MongoClientClosedError' }))).toBe(true);
    expect(isClosedClientError(new Error('Operation interrupted because client was closed'))).toBe(true);
    expect(isClosedClientError(new Error('Cannot use a session that has ended'))).toBe(true);
    expect(isClosedClientError(new Error('Topology is closed'))).toBe(true);
  });
  test('leaves other errors alone', () => {
    expect(isClosedClientError(new Error('E11000 duplicate key'))).toBe(false);
    expect(isClosedClientError('client was closed')).toBe(false);
    expect(isClosedClientError(undefined)).toBe(false);
  });
});

describe('makeShutdown', () => {
  test('stops once, logs a clean shutdown and exits 0', async () => {
    const lines: string[] = [];
    const codes: number[] = [];
    let stops = 0;
    const shutdown = makeShutdown({
      stop: async () => { stops++; }, limitMs: 1000, log: l => lines.push(l), exit: c => codes.push(c),
    });
    expect(shutdown.started).toBe(false);
    await Promise.all([shutdown('SIGTERM'), shutdown('SIGINT')]);
    expect(shutdown.started).toBe(true);
    expect(stops).toBe(1);
    expect(codes).toEqual([0]);
    expect(lines).toEqual(['[habitica] SIGTERM: shutting down', '[habitica] shut down cleanly']);
  });

  test('exits 0 at the limit when stop hangs, and when stop fails', async () => {
    const codes: number[] = [];
    const lines: string[] = [];
    await makeShutdown({ stop: () => new Promise(() => {}), limitMs: 50, log: l => lines.push(l), exit: c => codes.push(c) })('SIGTERM');
    await makeShutdown({ stop: async () => { throw new Error('boom'); }, limitMs: 50, log: l => lines.push(l), exit: c => codes.push(c) })('SIGTERM');
    expect(codes).toEqual([0, 0]);
    expect(lines[1]).toContain('still busy after 50 ms');
    expect(lines[3]).toContain('boom');
  });
});
