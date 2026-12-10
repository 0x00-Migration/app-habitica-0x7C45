// Helpers for the end-to-end tests (e2e/*.e2e.ts, run by `acdev test`).
//
// Why the tests start their own session instead of using the `app` fixture: in a fixture session web storage lives
// in memory per page load, so localStorage is empty again after every navigation (acdev 1.2.3, runtime acde/1.1.1).
// Habitica keeps its login in localStorage and reloads the page right after registering and logging in, so it could
// never stay logged in there. launchApp() starts the app with its storage in a folder under the test's HOME, inside
// a minimal desktop, which also lets a test open a second window of the app (sharing backend and storage, as on
// Dopame OS) and stop and start the whole app again ("restart"). The fixture's own session stays idle.
//
// Selectors are roles and accessible names only (patch 0014 adds the names the core flows were missing). Where the
// runtime leaves a control out of its semantic tree (Bootstrap's custom checkboxes are opacity: 0, which the tree
// skips), its label is clicked by its text, as a person would. Dialogs are the one place found by an attribute,
// [role="dialog"], and then searched by role and name inside: see dialog().
//
// Art from the S3 bucket can be slow: nothing here waits for or asserts on images.
import { Acde, expect, type AppWindow } from 'acdev/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const PROJECT = resolve(import.meta.dir, '..');

export interface AppSession {
  acde: Acde;
  app: AppWindow;
  home: string;
  // Everything the backend printed since this session started.
  backendLog(): string;
  close(): Promise<void>;
}

// A desktop with nothing on it: it only hosts the app's windows.
function writeDesktop(dir: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'acde.config.jsonc'), JSON.stringify({
    type: 'desktop', id: 'e2edesktop', label: 'E2E desktop', entry: 'index.html', services: {}, apps: [],
  }));
  writeFileSync(join(dir, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"><title>E2E desktop</title></head><body></body></html>');
}

// Starts the app (backend and one window) with storage under `home`. Calling it again with the same `home` after
// close() is a restart: same data directory, same localStorage, same MongoDB. `env` adds to the session's
// environment (XDG_DATA_HOME, say, to put the app's data directory somewhere known).
export async function launchApp(home: string, env: Record<string, string> = {}): Promise<AppSession> {
  const desktop = join(home, 'e2e-desktop');
  const storage = join(home, 'e2e-storage');
  writeDesktop(desktop);
  mkdirSync(storage, { recursive: true });
  const acde = await Acde.launch({
    dirs: [PROJECT],
    desktop,
    headless: true,
    force: true,
    env: { HOME: home, ACDE_STORAGE: storage, ...env },
  });
  let closed = false;
  try {
    const app = await acde.open('habitica', { timeout: 60_000 });
    await pastStartingPage(app);
    return {
      acde,
      app,
      home,
      backendLog: () => logText(acde),
      close: async () => {
        if (closed) return;
        closed = true;
        await acde.close();
        saveLog(acde);
      },
    };
  } catch (error) {
    await acde.close();
    throw error;
  }
}

// A new backend first answers with the starting page (src/backend/starting-page.ts), which loads the window's URL again
// once Habitica (or the setup page) answers. Waits until that has happened, so no test starts on a page about to go.
export async function pastStartingPage(page: AppWindow, timeoutMs = 60_000): Promise<void> {
  // Past it once the backend no longer answers as the starting server (see src/backend/starting-page.ts) and the
  // window no longer shows the starting page (it moves on by itself right after). Asked from the page, which may still
  // be loading, or going away while it moves on: those errors just mean "not yet".
  const past = `fetch('/api/v4/status', { cache: 'no-store' })
    .then(r => r.text().then(() => !r.headers.get('x-habitica-starting')))
    .then(up => up && !(document.title === 'Habitica' && document.querySelector('main[role="status"]')))`;
  const end = Date.now() + timeoutMs;
  let last: unknown;
  for (;;) {
    try {
      if (await page.evaluate<boolean>(past)) return;
    } catch (error) {
      last = error;
    }
    if (Date.now() > end) throw new Error(`still on the starting page after ${timeoutMs} ms${last ? ` (${String(last)})` : ''}`);
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}

// The whole output of the session, written to $HABITICA_E2E_LOGS (a folder) when it is set, once the session has
// ended (so the backend's shutdown lines are in it). scripts/quality-check.sh reads these.
function saveLog(acde: Acde): void {
  const root = process.env.HABITICA_E2E_LOGS;
  if (!root) return;
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, `${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2, 6)}.log`), logText(acde));
}

function logText(acde: Acde): string {
  const logs = (acde as unknown as { logs?: { tail?: (n: number) => { text: string } } }).logs;
  return logs?.tail ? logs.tail(1_000_000).text : '';
}

// On a failure, what the test's own session showed: acdev test keeps evidence of the fixture's session only. Written
// to $HABITICA_E2E_EVIDENCE (a folder) when it is set.
export async function keepEvidence(session: AppSession): Promise<void> {
  const root = process.env.HABITICA_E2E_EVIDENCE;
  if (!root) return;
  const dir = join(root, `${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  try {
    await session.acde.screen({ path: join(dir, 'screen.png') });
    writeFileSync(join(dir, 'snapshot.txt'), (await session.acde.snapshot()).text);
  } catch (error) {
    writeFileSync(join(dir, 'error.txt'), String(error));
  }
  writeFileSync(join(dir, 'output.log'), session.backendLog());
  console.log(`evidence of the app session: ${dir}`);
}

// The backend lines of the log (the runtime prefixes them with "[habitica#backend]").
export function backendLines(session: AppSession): string[] {
  return session.backendLog().split('\n').filter(line => line.includes('habitica#backend'));
}

// Another window of the app, as the desktop opens it: same backend, same storage (so the same login).
export async function openSecondWindow(session: AppSession): Promise<AppWindow> {
  const opened = await session.acde.evaluate<string>('desktop',
    "import('acde:open').then(m => m.open('habitica', null, { newWindow: true })).then(r => JSON.stringify(r))");
  const { window } = JSON.parse(opened) as { window: number };
  const second = session.acde.window({ app: 'habitica', id: window });
  await second.waitFor({ state: 'open', timeout: 30_000 });
  return second;
}

// Usernames: letters, digits, - and _, at most 20 characters. One run id per test process, plus a suffix per user.
const RUN = Date.now().toString(36).slice(-6) + Math.random().toString(36).slice(2, 4);
export function uniqueName(suffix: string): string {
  return `e${RUN}${suffix}`.slice(0, 20);
}

export const PASSWORD = 'correct-horse-9';

// The cookie banner of a logged-out page: declined, so it does not cover anything.
async function declineCookies(page: AppWindow): Promise<void> {
  const deny = page.getByRole('button', { name: 'Deny Non-Essential Cookies' });
  if (await deny.isVisible()) await deny.click();
}

// Registers through the UI (home page form, then the username step) and goes through the avatar setup, ending on the
// tasks page. No e-mail is sent (patch 0004), none needs to be read.
export async function registerUser(page: AppWindow, suffix: string): Promise<{ username: string; password: string }> {
  const username = uniqueName(suffix);
  await expect(page.getByRole('heading', { name: 'Sign Up For Free' })).toBeVisible({ timeout: 60_000 });
  await declineCookies(page);
  await page.getByRole('textbox', { name: 'Email' }).fill(`${username}@example.com`);
  await page.getByRole('textbox', { name: 'Password', exact: true }).fill(PASSWORD);
  await page.getByRole('textbox', { name: 'Confirm Password' }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Continue' }).click();

  await expect(page.getByRole('heading', { name: 'What should we call you?' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Username' }).fill(username);
  await page.getByText(/^You confirm that you are at least 18 years old/).click();
  const getStarted = page.getByRole('button', { name: 'Get Started' });
  await expect(getStarted).toBeEnabled({ timeout: 10_000 });
  await afterReload(page, () => getStarted.click(), 0);
  // The client reloads the page once registered.
  await afterReload(page, () => expect(dialog(page).getByRole('button', { name: 'Next', exact: true }))
    .toBeVisible({ timeout: 60_000 }));

  await finishAvatarSetup(page);
  await expect(page.getByText(`@${username}`)).toBeVisible();
  return { username, password: PASSWORD };
}

// Runs `check` (an assertion) until it passes while the page may be reloading: a locator used during a reload fails
// at once with "the page went away"; that is retried, anything else is thrown.
export async function afterReload(page: AppWindow, check: () => Promise<unknown>, timeoutMs = 60_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    try {
      await check();
      return;
    } catch (error) {
      if (!/page went away|no longer|closed the connection/i.test(String(error))) throw error;
      // An action that set off the reload itself (a click on a submit button) is not repeated.
      if (timeoutMs === 0) return;
      if (Date.now() > end) throw error;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }
}

// The open dialog (bootstrap-vue modal, role="dialog"). Found by its role attribute, then searched by role and name
// inside: the runtime's role and text locators only reach about the first 600 elements of a page's semantic tree
// (acdev 1.2.3), and bootstrap-vue appends dialogs at the end of <body>, after the ~900 elements of the tasks page.
// A locator scoped to an element searches that element's own subtree, which has no such limit.
export function dialog(page: AppWindow) {
  return page.locator('[role="dialog"]');
}

// The first-visit avatar dialog: Next, then Finish (with no interests chosen it adds the example tasks).
export async function finishAvatarSetup(page: AppWindow): Promise<void> {
  const next = dialog(page).getByRole('button', { name: 'Next', exact: true });
  const finish = dialog(page).getByRole('button', { name: 'Finish', exact: true });
  await expect(next).toBeVisible({ timeout: 60_000 });
  // A click while the dialog is still fading in can be lost: click Next until Finish shows.
  for (let attempt = 0; !(await finish.isVisible()); attempt += 1) {
    if (attempt === 10) throw new Error('the avatar dialog did not go to its second page');
    if (await next.isVisible()) await next.click();
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  await finish.click();
  // Then the guide's first tour step (an intro.js tooltip, role="dialog"; drawn thanks to patch 0016).
  await dismissTour(page);
  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Habits', level: 2 })).toBeVisible();
}

// The guide's tour tooltip ("Let's Go!"), shown on the first visit of some pages.
export async function dismissTour(page: AppWindow): Promise<void> {
  const go = dialog(page).getByRole('button', { name: "Let's Go!" });
  await expect(go).toBeVisible({ timeout: 30_000 });
  await go.click();
  await expect(go).toHaveCount(0);
}

export async function logOut(page: AppWindow): Promise<void> {
  await page.getByRole('button', { name: 'User', exact: true }).click();
  await page.getByText('Log Out', { exact: true }).click();
  await afterReload(page, () => expect(page.getByRole('link', { name: 'Log In' })).toBeVisible({ timeout: 30_000 }));
}

export async function logIn(page: AppWindow, username: string, password: string): Promise<void> {
  await page.getByRole('link', { name: 'Log In' }).click();
  await declineCookies(page);
  await page.getByRole('textbox', { name: 'Username or Email (case-sensitive)' }).fill(username);
  await page.getByRole('textbox', { name: 'Password' }).fill(password);
  await page.getByRole('button', { name: 'Log In' }).click();
  await afterReload(page, () => expect(page.getByText(`@${username}`)).toBeVisible({ timeout: 30_000 }));
}

export type Column = 'Habit' | 'Daily' | 'To Do' | 'Reward';

// Adds a task with the column's quick-add box and Enter (patch 0017 makes Enter work there).
export async function quickAdd(page: AppWindow, column: Column, text: string): Promise<void> {
  const box = page.getByRole('textbox', { name: `Add a ${column}` });
  await box.fill(text);
  await box.press('Enter');
  await expect(page.getByRole('heading', { name: text, level: 3 })).toBeVisible();
  await expect(box).toHaveValue('');
}

// The top bar's gold (a whole number, as shown) and the experience bar's value (patch 0014 names both).
export async function shownGold(page: AppWindow): Promise<number> {
  return Number((await page.getByRole('status', { name: 'Gold' }).textContent()).trim());
}

export async function shownExp(page: AppWindow): Promise<number> {
  const bar = page.getByRole('progressbar', { name: 'Experience' }).first();
  return Number(await bar.evaluate(element => element.getAttribute('aria-valuenow')));
}

// The API, called from the page with the logged-in user's own credentials (x-api-user / x-api-key, the documented
// way; the client keeps them in localStorage). Test setup only: what the tests check goes through the UI.
export async function api<T = unknown>(page: AppWindow, method: string, path: string, body?: unknown,
  auth?: { id: string; apiToken: string }): Promise<T> {
  const code = `(async () => {
    const auth = ${JSON.stringify(auth ?? null)} ?? JSON.parse(localStorage.getItem('habit-mobile-settings')).auth;
    const headers = { 'content-type': 'application/json', 'x-client': 'habitica-e2e',
      'x-api-user': auth.apiId ?? auth.id, 'x-api-key': auth.apiToken };
    const response = await fetch(${JSON.stringify(path)}, { method: ${JSON.stringify(method)}, headers,
      body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} });
    const json = await response.json();
    if (!json.success) throw new Error(response.status + ' ' + json.error + ': ' + json.message);
    return JSON.stringify(json.data);
  })()`;
  return JSON.parse(await page.evaluate<string>(code)) as T;
}

export interface UserData {
  id: string;
  stats: { gp: number; exp: number; lvl: number; class: string };
  flags: { classSelected: boolean };
  party: { _id?: string };
}

export function getUser(page: AppWindow): Promise<UserData> {
  return api<UserData>(page, 'GET', '/api/v3/user');
}

// Test setup: raises the user's gold to at least `amount` the way a player earns it (To Do's created and scored up
// through the API), then syncs the page so the top bar shows it.
export async function raiseGold(page: AppWindow, amount: number): Promise<number> {
  // Earning that much also levels the user up; the level-up dialog is turned off (Settings > "Don't show the level up
  // dialog", preferences.suppressModals.levelUp) so it does not cover the page.
  await api(page, 'PUT', '/api/v3/user', { 'preferences.suppressModals.levelUp': true });
  let { gp } = (await getUser(page)).stats;
  for (let i = 0; gp < amount; i += 1) {
    if (i >= 40) throw new Error(`gold still ${gp} after 40 To Do's`);
    const task = await api<{ id: string }>(page, 'POST', '/api/v3/tasks/user', { type: 'todo', text: `Gold ${i}` });
    gp = (await api<{ gp: number }>(page, 'POST', `/api/v3/tasks/${task.id}/score/up`)).gp;
  }
  await sync(page);
  await expect.poll(() => shownGold(page)).toBe(Math.floor(gp));
  // Scoring To Do's finds the first drops; their dialog ("You found new items!") is closed.
  await closeDialogs(page);
  return gp;
}

// Closes the dialogs the game opens on its own (drops, achievements …) with Escape, as a player would; waits a little
// first, since they open after the server's answer.
export async function closeDialogs(page: AppWindow): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 1500));
    if (await dialog(page).count() === 0) return;
    await dialog(page).first().press('Escape');
  }
  await expect(dialog(page)).toHaveCount(0);
}

// The top bar's Sync button: reloads the user and tasks from the server.
export async function sync(page: AppWindow): Promise<void> {
  await page.getByRole('link', { name: 'Sync' }).click();
}

// Registers a user through the API only (for the "other player" in a test); the page's own login is untouched.
export async function registerByApi(page: AppWindow, suffix: string):
  Promise<{ username: string; id: string; apiToken: string }> {
  const username = uniqueName(suffix);
  const code = `fetch('/api/v4/user/auth/local/register', { method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: ${JSON.stringify(username)}, email: ${JSON.stringify(`${username}@example.com`)},
        password: ${JSON.stringify(PASSWORD)}, confirmPassword: ${JSON.stringify(PASSWORD)} }) })
    .then(r => r.json()).then(j => { if (!j.success) throw new Error(j.message); return JSON.stringify(j.data); })`;
  const data = JSON.parse(await page.evaluate<string>(code)) as { id: string; apiToken: string };
  return { username, id: data.id, apiToken: data.apiToken };
}
