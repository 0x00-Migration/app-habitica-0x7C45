// Tests for patches/0003 and 0004: they run upstream's BUILT server files (website/transpiled-babel), the only form
// in which upstream runs under Bun, each in a subprocess with NODE_ENV=production so module-level nconf reads see
// the env set here. Needs `bun install` to have built upstream/ first.
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const built = resolve(import.meta.dir, '../upstream/website/transpiled-babel');

// Dummy values only: what the upstream modules read at import time.
const baseEnv: Record<string, string> = {
  PATH: process.env.PATH ?? '',
  HOME: process.env.HOME ?? '',
  NODE_ENV: 'production',
  IS_PROD: 'true',
  BASE_URL: 'http://localhost:3000',
  SESSION_SECRET: 'dummy-session-secret',
  SESSION_SECRET_KEY: '0'.repeat(64),
  SESSION_SECRET_IV: '0'.repeat(32),
  PAYPAL_CLIENT_ID: 'dummy',
  PAYPAL_CLIENT_SECRET: 'dummy',
  PAYPAL_BILLING_PLANS_basic_3mo: 'dummy',
  PAYPAL_BILLING_PLANS_basic_6mo: 'dummy',
  PAYPAL_BILLING_PLANS_google_6mo: 'dummy',
  PAYPAL_BILLING_PLANS_basic_12mo: 'dummy',
  PAYPAL_MODE: 'sandbox',
};

async function runUpstream(script: string, env: Record<string, string>) {
  const proc = Bun.spawn([process.execPath, '-e', script], {
    cwd: built,
    env: { ...baseEnv, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { stdout, stderr, code };
}

// Same call the real backend makes before loading anything else.
const setup = `require(${JSON.stringify(join(built, 'libs/setupNconf.js'))}).default();`;

describe('upstream patches', () => {
  test('content cache path follows env', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'habitica-cache-'));
    try {
      const script = `${setup}
        const c = require(${JSON.stringify(join(built, 'libs/content.js'))});
        console.log(JSON.stringify({ path: c.CONTENT_CACHE_PATH }));
        process.exit(0);`;
      const r = await runUpstream(script, { HABITICA_CONTENT_CACHE_PATH: dir });
      expect(r.stderr).toBe('');
      expect(JSON.parse(r.stdout.trim().split('\n').pop()!).path).toBe(`${dir}/`);

      const r2 = await runUpstream(script, { HABITICA_CONTENT_CACHE_PATH: `${dir}/` });
      expect(JSON.parse(r2.stdout.trim().split('\n').pop()!).path).toBe(`${dir}/`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test('content cache directory is created on first write', async () => {
    const root = mkdtempSync(join(tmpdir(), 'habitica-cache-'));
    const dir = join(root, 'missing', 'cache');
    try {
      const script = `${setup}
        const c = require(${JSON.stringify(join(built, 'libs/content.js'))});
        const res = { set() {}, status() { return this; }, send() {}, sendFile() {} };
        c.serveContent(res, 'en', '', true);
        console.log('served');
        process.exit(0);`;
      const r = await runUpstream(script, { HABITICA_CONTENT_CACHE_PATH: dir });
      expect(r.stdout).toContain('served');
      expect(existsSync(join(dir, 'en.json'))).toBe(true);
      expect(readFileSync(join(dir, 'en.json'), 'utf8').length).toBeGreaterThan(1000);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  test('sendTxn without worker resolves null', async () => {
    const script = `${setup}
      // Importing the models without MongoDB configured also rejects (analytics connection): count only email ones.
      let unhandled = 0;
      process.on('unhandledRejection', e => { if (/queue|email/i.test(String(e && e.message))) unhandled += 1; });
      const { sendTxn } = require(${JSON.stringify(join(built, 'libs/email.js'))});
      (async () => {
        let result;
        try {
          result = await sendTxn({ email: 'a@b.c', name: 'a' }, 'welcome');
        } catch (e) {
          result = 'rejected: ' + e.message;
        }
        await new Promise(r => setTimeout(r, 50));
        console.log(JSON.stringify({ result, unhandled }));
        process.exit(0);
      })();`;
    const r = await runUpstream(script, {});
    expect(JSON.parse(r.stdout.trim().split('\n').pop()!)).toEqual({ result: null, unhandled: 0 });
  }, 60_000);
});
