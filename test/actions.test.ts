// The system agent's actions: patch 0022's website/client/src/libs/acdeActions.js (loaded from upstream/, so
// `bun install` must have applied the patches) against a fake Habitica API, and the declarations in acde.config.jsonc.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ACTION_NAMES } from '../src/backend/actions';
import { renderSetup } from '../src/backend/setup-page';

const root = resolve(import.meta.dir, '..');
const lib = await import(resolve(root, 'upstream/website/client/src/libs/acdeActions.js'));

type Task = Record<string, any>;

// A tiny in-memory Habitica: just the endpoints the handlers use, answering like the real API ({ data }), and
// throwing like axios ({ response: { status, data: { message } } }).
function fakeHabitica() {
  const user: Record<string, any> = {
    auth: { local: { username: 'alice' } }, profile: { name: 'Alice' },
    stats: { lvl: 3, class: 'warrior', hp: 47.123, maxHealth: 50, exp: 12, toNextLevel: 150, mp: 20, maxMP: 36, gp: 5 },
    party: {},
  };
  const tasks: Task[] = [];
  const chat: any[] = [];
  const calls: string[] = [];
  let n = 0;
  // Like axios: its own code (which is no action error code) and the API's answer.
  const err = (status: number, message: string) => Object.assign(new Error(`Request failed with status code ${status}`),
    { code: status < 500 ? 'ERR_BAD_REQUEST' : 'ERR_BAD_RESPONSE', response: { status, data: { message } } });
  const plural: Record<string, string> = { habits: 'habit', dailys: 'daily', todos: 'todo', rewards: 'reward' };
  async function api(method: string, url: string, body?: any) {
    calls.push(`${method} ${url}`);
    let m: RegExpMatchArray | null;
    if (method === 'get' && (m = url.match(/^\/api\/v4\/tasks\/user\?type=(\w+)$/))) {
      if (m[1] === 'completedTodos') return { data: tasks.filter(t => t.type === 'todo' && t.completed) };
      return { data: tasks.filter(t => t.type === plural[m![1]] && !(t.type === 'todo' && t.completed)) };
    }
    if (method === 'post' && url === '/api/v4/tasks/user') {
      const t = { _id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, priority: 1, completed: false, ...body };
      tasks.push(t);
      return { data: t };
    }
    if (method === 'post' && (m = url.match(/^\/api\/v4\/tasks\/([\w-]+)\/score\/(up|down)$/))) {
      const t = tasks.find(x => x._id === m![1]);
      if (!t) throw err(404, 'Task not found.');
      // Like the real API: a done to-do / daily scored up again (or an open one down) is a 401 that is no sign-in problem.
      if ((t.type === 'todo' || t.type === 'daily') && Boolean(t.completed) === (m[2] === 'up')) {
        throw err(401, 'Your session is outdated. Please refresh or sync.');
      }
      if (t.type === 'reward') {
        if (user.stats.gp < t.value) throw err(401, 'Not Enough Gold');
        user.stats.gp -= t.value;
      } else if (m[2] === 'up') {
        user.stats.gp += 1.5; user.stats.exp += 5; if (t.type !== 'habit') t.completed = true;
      } else {
        user.stats.hp -= 1; if (t.type !== 'habit') t.completed = false;
      }
      return { data: { delta: 1, hp: user.stats.hp, mp: user.stats.mp, exp: user.stats.exp, gp: user.stats.gp, lvl: user.stats.lvl } };
    }
    if (method === 'delete' && (m = url.match(/^\/api\/v4\/tasks\/([\w-]+)$/))) {
      const i = tasks.findIndex(x => x._id === m![1]);
      if (i < 0) throw err(404, 'Task not found.');
      tasks.splice(i, 1);
      return { data: {} };
    }
    if (method === 'get' && url.startsWith('/api/v4/user')) return { data: user };
    if ((m = url.match(/^\/api\/v4\/groups\/([\w-]+)\/chat$/))) {
      if (m[1] !== user.party._id) throw err(404, 'Group not found.');
      if (method === 'get') return { data: chat };
      // The real API answers a new message with an ISO date and lists the chat with milliseconds.
      const msg = { id: `m${chat.length}`, text: body.message, timestamp: 1000, user: 'Alice', username: 'alice' };
      chat.unshift(msg);
      return { data: { message: { ...msg, timestamp: new Date(1000).toISOString() } } };
    }
    throw new Error(`unexpected ${method} ${url}`);
  }
  return { user, tasks, chat, calls, api };
}

function setup(signedIn = true) {
  const h = fakeHabitica();
  let refreshed = 0;
  const handlers = lib.makeHandlers({ api: h.api, isSignedIn: () => signedIn, refresh: async () => { refreshed += 1; } });
  return { ...h, handlers, refreshed: () => refreshed };
}

describe('system agent actions', () => {
  test('every declared action has a handler, and the setup page knows every name', async () => {
    const config = readFileSync(resolve(root, 'acde.config.jsonc'), 'utf8')
      .replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1');
    const declared = JSON.parse(config).actions as { name: string; annotations?: Record<string, boolean> }[];
    const names = declared.map(a => a.name).sort();
    expect(Object.keys(setup().handlers).sort()).toEqual(names);
    expect([...ACTION_NAMES].sort()).toEqual(names);
    const byName = Object.fromEntries(declared.map(a => [a.name, a.annotations ?? {}]));
    expect(byName.delete_task.destructive).toBe(true);
    for (const ro of ['list_tasks', 'get_stats', 'read_party_chat']) expect(byName[ro].readOnly).toBe(true);
    for (const w of ['create_task', 'score_task', 'buy_reward', 'post_party_chat']) expect(byName[w].readOnly).toBeUndefined();

    // The setup page (and the offline notice) answer every declared name with a clean habitica_not_running error
    // while Habitica waits for MongoDB, instead of leaving an agent's call to time out with no_handler.
    const { OFFLINE_HTML } = await import('../src/backend/offline-page');
    for (const page of [
      renderSetup({ ok: false, reason: 'unreachable', detail: 'connect ECONNREFUSED 127.0.0.1:27017' }, '/d', false),
      OFFLINE_HTML,
    ]) {
      expect(page).toContain('acde:actions');
      expect(page).toContain('habitica_not_running');
      for (const name of names) expect(page).toContain(`"${name}"`);
    }
  });

  test('signed out: every action answers signed_out and calls nothing', async () => {
    const s = setup(false);
    for (const [, handler] of Object.entries(s.handlers) as [string, (a: unknown) => Promise<any>][]) {
      expect((await handler({})).error.code).toBe('signed_out');
    }
    expect(s.calls).toEqual([]);
  });

  test('create, list by type, score, complete and delete', async () => {
    const s = setup();
    const created = await s.handlers.create_task({ type: 'todo', text: 'Write report', notes: 'by Friday', difficulty: 'hard' });
    expect(created).toMatchObject({ ok: true, output: { task: { type: 'todo', text: 'Write report', notes: 'by Friday', difficulty: 'hard', completed: false } } });
    expect(s.tasks[0].priority).toBe(2);
    await s.handlers.create_task({ type: 'habit', text: 'Drink water' });
    const todos = await s.handlers.list_tasks({ type: 'todo' });
    expect(todos.output.tasks.map((t: Task) => t.text)).toEqual(['Write report']);
    expect((await s.handlers.list_tasks({})).output.tasks).toHaveLength(2);

    const scored = await s.handlers.score_task({ task: '  write REPORT ' });
    expect(scored).toMatchObject({ ok: true, output: { direction: 'up', task: { text: 'Write report', completed: true }, stats: { gold: 6.5, exp: 17 } } });
    expect((await s.handlers.list_tasks({ type: 'todo' })).output.tasks).toEqual([]);
    expect((await s.handlers.list_tasks({ type: 'todo', includeCompleted: true })).output.tasks[0].completed).toBe(true);
    // Done already: a clean answer, and no call the API would refuse with a 401 (which the window shows as an error).
    const before = s.calls.length;
    expect((await s.handlers.score_task({ task: 'Write report' })).error)
      .toEqual({ code: 'invalid', message: '"Write report" is already completed; direction "down" makes it open again' });
    expect(s.calls.slice(before).filter(c => c.includes('/score/'))).toEqual([]);
    expect(await s.handlers.score_task({ task: 'Write report', direction: 'down' }))
      .toMatchObject({ ok: true, output: { direction: 'down', task: { text: 'Write report', completed: false } } });
    expect((await s.handlers.score_task({ task: 'Write report', direction: 'down' })).error)
      .toEqual({ code: 'invalid', message: '"Write report" is not completed; direction "up" completes it' });

    const id = s.tasks[0]._id;
    expect(await s.handlers.delete_task({ task: id })).toMatchObject({ ok: true, output: { deleted: { id, text: 'Write report' } } });
    expect(s.tasks.map(t => t.text)).toEqual(['Drink water']);
    expect(s.refreshed()).toBeGreaterThanOrEqual(5);
  });

  test('clean errors: bad input, unknown, ambiguous, habit without a minus', async () => {
    const s = setup();
    expect((await s.handlers.create_task({ type: 'quest', text: 'x' })).error.code).toBe('invalid');
    expect((await s.handlers.create_task({ type: 'todo', text: '  ' })).error.code).toBe('invalid');
    expect((await s.handlers.create_task({ type: 'todo', text: 'x', difficulty: 'insane' })).error.code).toBe('invalid');
    expect((await s.handlers.list_tasks({ type: 'nope' })).error.code).toBe('invalid');
    expect((await s.handlers.score_task({ task: 'nothing' })).error.code).toBe('not_found');
    expect((await s.handlers.score_task({ task: '00000000-0000-4000-8000-000000000099' })).error.code).toBe('not_found');
    expect((await s.handlers.score_task({ task: 'x', direction: 'sideways' })).error.code).toBe('invalid');
    await s.handlers.create_task({ type: 'todo', text: 'Same' });
    await s.handlers.create_task({ type: 'daily', text: 'same' });
    const amb = await s.handlers.score_task({ task: 'same' });
    expect(amb.error.code).toBe('ambiguous');
    expect(amb.error.message).toContain(s.tasks[0]._id);
    await s.handlers.create_task({ type: 'habit', text: 'Only good' });
    s.tasks[2].down = false;
    expect((await s.handlers.score_task({ task: 'Only good', direction: 'down' })).error.code).toBe('invalid');
  });

  test('rewards: created with a cost, bought, refused when gold is short', async () => {
    const s = setup();
    s.user.stats.gp = 15;
    expect(await s.handlers.create_task({ type: 'reward', text: 'Coffee', cost: 10 }))
      .toMatchObject({ ok: true, output: { task: { type: 'reward', cost: 10 } } });
    expect((await s.handlers.score_task({ task: 'Coffee' })).error).toEqual({ code: 'invalid', message: '"Coffee" is a reward: use buy_reward.' });
    expect(await s.handlers.buy_reward({ reward: 'coffee' })).toEqual({ ok: true, output: { reward: 'Coffee', cost: 10, gold: 5 } });
    const before = s.calls.length;
    const short = await s.handlers.buy_reward({ reward: 'Coffee' });
    expect(short.error).toEqual({ code: 'not_enough_gold', message: 'Not enough gold: "Coffee" costs 10, the user has 5' });
    expect(s.calls.slice(before).filter(c => c.includes('/score/'))).toEqual([]); // checked before, no refused call
    expect(s.user.stats.gp).toBe(5);
  });

  test('stats', async () => {
    const s = setup();
    expect(await s.handlers.get_stats({})).toEqual({
      ok: true,
      output: {
        username: 'alice', displayName: 'Alice', level: 3, class: 'warrior', hp: 47.12, maxHp: 50, exp: 12,
        expToNextLevel: 150, mana: 20, maxMana: 36, gold: 5, inParty: false,
      },
    });
  });

  test('party chat: no party, then post and read', async () => {
    const s = setup();
    expect((await s.handlers.post_party_chat({ message: 'hi' })).error.code).toBe('no_party');
    expect((await s.handlers.read_party_chat({})).error.code).toBe('no_party');
    s.user.party = { _id: 'party-1' };
    expect((await s.handlers.post_party_chat({ message: ' ' })).error.code).toBe('invalid');
    expect(await s.handlers.post_party_chat({ message: 'Hello party' }))
      .toEqual({ ok: true, output: { id: 'm0', text: 'Hello party', timestamp: 1000 } });
    await s.handlers.post_party_chat({ message: 'Second' });
    expect((await s.handlers.read_party_chat({ limit: 1 })).output.messages).toEqual([{ from: 'Alice', text: 'Second', timestamp: 1000 }]);
  });

  test('API errors become action errors', () => {
    expect(lib.apiError(new Error('Network Error')).error.code).toBe('unavailable');
    const e401 = (data: Record<string, string>) => lib.apiError({ response: { status: 401, data } });
    // Only the credential errors mean signed out …
    expect(e401({ error: 'NotAuthorized', message: 'Missing authentication headers.' }).error.code).toBe('signed_out');
    expect(e401({ error: 'NotAuthorized', message: 'There is no account that uses those credentials.' }).error.code).toBe('signed_out');
    expect(e401({ error: 'invalid_credentials', message: 'Es gibt keinen Account mit diesen Zugangsdaten.' }).error.code).toBe('signed_out');
    // … Habitica's other 401s are refusals with their own message.
    expect(e401({ error: 'NotAuthorized', message: 'Your session is outdated. Please refresh or sync.' }))
      .toEqual({ error: { code: 'failed', message: 'Your session is outdated. Please refresh or sync.' } });
    expect(e401({ error: 'NotAuthorized', message: 'You can\'t delete this because it\'s part of a challenge.' }).error.code).toBe('failed');
    expect(e401({ error: 'NotAuthorized', message: 'Not Enough Gold' })).toEqual({ error: { code: 'not_enough_gold', message: 'Not Enough Gold' } });
    expect(lib.apiError({ response: { status: 500, data: { message: 'An unexpected error occurred.' } } }))
      .toEqual({ error: { code: 'failed', message: 'An unexpected error occurred.' } });
  });
});
