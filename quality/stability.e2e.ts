// The 「优秀」 checks that need a live session: a fresh data directory, data kept across a full quit, a clean shutdown
// when the last window closes, and MongoDB stopped and started under a running app. Run by scripts/quality-check.sh
// (HABITICA_QUALITY=1); skipped otherwise, because one of them stops the dev MongoDB and would break any other test
// running at the same time. Screenshots go to $HABITICA_QUALITY_OUT when it is set.
import { expect, test } from 'acdev/test';
import { existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  api, backendLines, getUser, keepEvidence, launchApp, logOut, openSecondWindow, pastStartingPage, quickAdd, registerUser,
  type AppSession,
} from '../e2e/helpers';

const ENABLED = process.env.HABITICA_QUALITY === '1';
const OUT = process.env.HABITICA_QUALITY_OUT;
const DEV_MONGO = resolve(import.meta.dir, '..', 'scripts', 'dev-mongo.sh');
const TIMEOUT = 360_000;

// One line per finding, collected by the script from the test output.
function note(text: string): void {
  for (const line of text.split('\n')) console.log(`quality: ${line}`);
}

async function shot(session: AppSession, name: string): Promise<void> {
  if (!OUT) return;
  mkdirSync(OUT, { recursive: true });
  await session.app.screenshot({ path: join(OUT, `${name}.png`) });
  note(`screenshot ${name}.png`);
}

function devMongo(command: 'up' | 'down'): void {
  const r = Bun.spawnSync(['bash', DEV_MONGO, command], { stdout: 'pipe', stderr: 'pipe', timeout: 180_000 });
  const out = `${r.stdout.toString()}${r.stderr.toString()}`.trim();
  note(`dev-mongo.sh ${command}: ${out}`);
  if (r.exitCode !== 0) throw new Error(`dev-mongo.sh ${command} failed (${r.exitCode}): ${out}`);
}

function badLines(session: AppSession): string[] {
  return backendLines(session).filter(line => /unhandled rejection|uncaught exception/i.test(line));
}

function pageErrors(session: AppSession): string[] {
  return session.backendLog().split('\n').filter(line => /page error|unhandled rejection/i.test(line));
}

// The backend's process ids, from the runtime's "[habitica#backend] started (pid N, …)" lines.
function backendPids(session: AppSession): number[] {
  return [...session.backendLog().matchAll(/\[habitica#backend\] started \(pid (\d+)/g)].map(m => Number(m[1]));
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function withApp(home: string, env: Record<string, string>, body: (s: AppSession) => Promise<void>) {
  const session = await launchApp(home, env);
  try {
    await body(session);
  } catch (error) {
    await keepEvidence(session);
    throw error;
  } finally {
    await session.close();
  }
}

test.if(ENABLED)('a fresh data directory starts Habitica, not the setup page', async ({ home }) => {
  const xdg = join(home, 'xdg-data');
  const data = join(xdg, 'acde', 'apps', 'habitica');
  expect(existsSync(data)).toBe(false);
  await withApp(home, { XDG_DATA_HOME: xdg }, async session => {
    const { app } = session;
    await expect(app.getByRole('heading', { name: 'Sign Up For Free' })).toBeVisible({ timeout: 60_000 });
    await expect(app.getByRole('heading', { name: /需要 MongoDB|MongoDB needed/ })).toHaveCount(0);
    expect(await app.evaluate<string>('document.title')).not.toContain('MongoDB');
    // The backend made its data directory and its secrets there.
    expect(existsSync(join(data, 'secrets.json'))).toBe(true);
    note(`fresh data directory ${data}: secrets.json created, Habitica's home page shown, no setup page`);
    await shot(session, 'fresh-data-dir');
    expect(badLines(session)).toEqual([]);
    expect(pageErrors(session)).toEqual([]);
  });
}, TIMEOUT);

test.if(ENABLED)('data is kept across a full quit; closing the last window shuts the backend down cleanly', async ({ home }) => {
  const env = { XDG_DATA_HOME: join(home, 'xdg-data') };
  const todo = 'Kept across quit';
  const displayName = `Quality ${Date.now().toString(36)}`;
  let username = '';

  // 1. Create data: a To Do and a server-side setting (the display name, Settings > Display Name).
  await withApp(home, env, async session => {
    const { app } = session;
    ({ username } = await registerUser(app, 'q'));
    await quickAdd(app, 'To Do', todo);
    await app.getByRole('button', { name: 'User', exact: true }).click();
    await app.getByText('Settings', { exact: true }).click();
    const row = app.locator('tr').filter({ hasText: 'Display Name' });
    await row.getByText('Edit', { exact: true }).click();
    const input = app.locator('#changeDisplayname');
    await input.fill(displayName);
    await input.press('End'); // the form enables Save on keyup, which fill() does not send
    await app.getByRole('button', { name: 'Save' }).click();
    await expect(app.locator('tr').filter({ hasText: displayName })).toHaveCount(1, { timeout: 30_000 });
    expect((await api<{ profile: { name: string } }>(app, 'GET', '/api/v3/user')).profile.name).toBe(displayName);
    note(`created To Do "${todo}" and set the display name to "${displayName}" for @${username}`);
    expect(badLines(session)).toEqual([]);
  });
  // withApp closed the session: acdev runtime quit, so every window and the backend are gone (as `acdev stop`).

  // 2. Reopen: still logged in, both still there. Then close the app's last window, and open it again.
  await withApp(home, env, async session => {
    const { app } = session;
    await expect(app.getByRole('heading', { name: todo, level: 3 })).toBeVisible({ timeout: 60_000 });
    await expect(app.getByRole('heading', { name: displayName, level: 3 })).toBeVisible();
    expect((await getUser(app) as unknown as { profile: { name: string } }).profile.name).toBe(displayName);
    note('after a full quit and reopen: still logged in, the To Do and the display name are there');
    await shot(session, 'data-after-reopen');

    const closed = await app.close();
    note(`closed the last window: ${closed.text.split('\n')[0]}`);
    await expect.poll(() => backendLines(session).some(l => l.includes('[habitica] shut down cleanly')), { timeout: 15_000 })
      .toBe(true);
    const shutdown = backendLines(session).filter(l => /SIGTERM: shutting down|shut down cleanly|exited|stopped/.test(l));
    note(`backend after the last window closed:\n${shutdown.map(l => `    ${l.trim()}`).join('\n')}`);
    expect(badLines(session)).toEqual([]);

    const again = await session.acde.open('habitica', { timeout: 60_000 });
    await pastStartingPage(again); // a new backend: the starting page first
    await expect(again.getByRole('heading', { name: todo, level: 3 })).toBeVisible({ timeout: 60_000 });
    note(`reopened after closing the last window: logged in, To Do shown (backend starts: ${backendPids(session).length})`);
    await logOut(again);
    expect(badLines(session)).toEqual([]);
    expect(pageErrors(session)).toEqual([]);
  });
}, TIMEOUT);

test.if(ENABLED)('MongoDB stopped mid-session: the page shows an error, the backend recovers without exiting', async ({ home }) => {
  await withApp(home, {}, async session => {
    const { app } = session;
    await registerUser(app, 'm');
    const pids = backendPids(session);
    expect(pids.length).toBe(1);
    const [pid] = pids;
    note(`backend pid ${pid}`);

    let mongoDown = false;
    let second: Awaited<ReturnType<typeof openSecondWindow>> | undefined;
    try {
      devMongo('down');
      mongoDown = true;
      // A page action while MongoDB is gone: add a To Do.
      const t0 = Date.now();
      const box = app.getByRole('textbox', { name: 'Add a To Do' });
      await box.fill('Added while MongoDB is down');
      await box.press('Enter');
      const error = app.getByText('An unexpected error occurred.').first();
      await expect(error).toBeVisible({ timeout: 40_000 });
      note(`error notice visible ${Date.now() - t0} ms after the action`);
      // The page is still Habitica's, not a white screen.
      await expect(app.getByRole('heading', { name: 'Habits', level: 2 })).toBeVisible();
      await new Promise(r => setTimeout(r, 1500)); // the notice fades in
      await shot(session, 'mongo-down-error');
      // A window opened now gets the backend's notice (src/backend/offline-page.ts), not an endless loading screen.
      second = await openSecondWindow(session);
      await expect(second.getByRole('heading', { name: 'Habitica 暂时连不上 MongoDB' })).toBeVisible({ timeout: 30_000 });
      note('a window opened while MongoDB is down shows the "MongoDB connection lost" notice');
      await second.screenshot(OUT ? { path: join(OUT, 'mongo-down-new-window.png') } : {});
      expect(alive(pid)).toBe(true);
    } finally {
      if (mongoDown || !alive(pid)) devMongo('up');
    }

    // MongoDB is back: the API answers again and a page action works, in the same backend process.
    const t1 = Date.now();
    await expect.poll(async () => {
      try {
        return (await getUser(app)).id.length > 0;
      } catch {
        return false;
      }
    }, { timeout: 60_000 }).toBe(true);
    note(`API answers again ${Date.now() - t1} ms after MongoDB was up`);
    await quickAdd(app, 'To Do', 'Added after MongoDB is back');
    await app.getByRole('link', { name: 'Sync' }).click();
    await expect(app.getByRole('heading', { name: 'Added after MongoDB is back', level: 3 })).toBeVisible();
    // The notice window turns into Habitica by itself (it reloads every 5 s).
    await expect(second!.getByRole('heading', { name: 'Habits', level: 2 })).toBeVisible({ timeout: 30_000 });
    note('the notice window returned to Habitica by itself');
    await shot(session, 'mongo-recovered');
    expect(alive(pid)).toBe(true);
    expect(backendPids(session)).toEqual([pid]);
    note(`backend recovered without exiting: still pid ${pid}, one "started" line`);
    expect(badLines(session)).toEqual([]);
    // The page's failed requests while MongoDB was down: Habitica shows its notice from its axios interceptor, and the
    // store action that made the request leaves its rejection unhandled (upstream does not catch them). Those are the
    // only page errors allowed here.
    const errors = pageErrors(session);
    expect(errors.filter(l => !/AxiosError: Request failed with status code 5\d\d/.test(l))).toEqual([]);
    note(`page errors: ${errors.length}, all failed API requests (status 5xx) made while MongoDB was down`);
  });
}, TIMEOUT);
