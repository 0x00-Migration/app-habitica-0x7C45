// The five core features of Habitica (README 「核心功能怎么验」), then the system agent's actions, end to end in the real
// page runtime against the dev MongoDB (scripts/dev-mongo.sh up). See e2e/helpers.ts for why each test starts its own
// app session.
import { expect, test } from 'acdev/test';
import {
  api, backendLines, closeDialogs, dialog, dismissTour, getUser, keepEvidence, launchApp, logIn, logOut, openSecondWindow, quickAdd, raiseGold,
  registerByApi, registerUser, shownExp, shownGold, sync, uniqueName, type AppSession,
} from './helpers';

const TIMEOUT = 240_000;

// Runs `body` with a fresh app session; the session is closed even when the test fails.
async function withApp(home: string, body: (session: AppSession) => Promise<void>): Promise<void> {
  const session = await launchApp(home);
  try {
    await body(session);
  } catch (error) {
    await keepEvidence(session);
    throw error;
  } finally {
    await session.close();
  }
}

function unhandled(session: AppSession): string[] {
  return backendLines(session).filter(line => /unhandled rejection|uncaught exception/i.test(line));
}

test('registers a local account without email and logs back in', async ({ home }) => {
  await withApp(home, async session => {
    const { app } = session;
    const { username, password } = await registerUser(app, 'r');
    await expect(app.getByRole('heading', { name: username, level: 3 })).toBeVisible();
    // The avatar setup stays finished: a change of the user (a new task) does not reopen it (patch 0020).
    await quickAdd(app, 'To Do', 'Say hello');
    await new Promise(resolve => setTimeout(resolve, 2000));
    await expect(dialog(app)).toHaveCount(0);

    await logOut(app);
    // Logging out lands on the home page, not on "page not found" (patch 0019).
    await expect(app.getByRole('heading', { name: 'Sign Up For Free' })).toBeVisible();

    await logIn(app, username, password);
    await expect(app.getByRole('heading', { name: username, level: 3 })).toBeVisible();
    expect(unhandled(session)).toEqual([]);
  });
}, TIMEOUT);

test('registering a taken username shows an error', async ({ home }) => {
  await withApp(home, async session => {
    const { app } = session;
    const taken = await registerByApi(app, 't');

    await expect(app.getByRole('heading', { name: 'Sign Up For Free' })).toBeVisible({ timeout: 60_000 });
    await app.getByRole('textbox', { name: 'Email' }).fill(`${uniqueName('u')}@example.com`);
    await app.getByRole('textbox', { name: 'Password', exact: true }).fill('correct-horse-9');
    await app.getByRole('textbox', { name: 'Confirm Password' }).fill('correct-horse-9');
    await app.getByRole('button', { name: 'Continue' }).click();
    await app.getByRole('textbox', { name: 'Username' }).fill(taken.username);
    await app.getByText(/^You confirm that you are at least 18 years old/).click();

    await expect(app.getByText('Username already taken.')).toBeVisible({ timeout: 10_000 });
    await expect(app.getByRole('button', { name: 'Get Started' })).toBeDisabled();
    expect(unhandled(session)).toEqual([]);
  });
}, TIMEOUT);

test('completing a todo raises exp and gold and survives restart', async ({ home }) => {
  let exp = 0;
  let gold = 0;
  const habit = 'Drink water';
  const daily = 'Stretch';
  const todo = 'File the report';
  await withApp(home, async ({ app }) => {
    await registerUser(app, 'x');
    await quickAdd(app, 'Habit', habit);
    await quickAdd(app, 'Daily', daily);
    await quickAdd(app, 'To Do', todo);

    const expBefore = await shownExp(app);
    const goldBefore = await shownGold(app);
    const box = app.getByRole('checkbox', { name: todo });
    await expect(box).toHaveAttribute('aria-checked', 'false');
    await box.click();

    await expect.poll(() => shownExp(app)).toBeGreaterThan(expBefore);
    await expect.poll(() => shownGold(app)).toBeGreaterThan(goldBefore);
    exp = await shownExp(app);
    gold = await shownGold(app);
  });

  // Restart: every window closed and the backend stopped, then the app started again on the same data.
  await withApp(home, async ({ app }) => {
    await expect(app.getByRole('heading', { name: habit, level: 3 })).toBeVisible({ timeout: 60_000 });
    await expect(app.getByRole('heading', { name: daily, level: 3 })).toBeVisible();
    await expect.poll(() => shownExp(app)).toBe(exp);
    await expect.poll(() => shownGold(app)).toBe(gold);
    // The completed To Do is under "Complete", still checked.
    await app.getByRole('button', { name: 'Complete', exact: true }).click();
    await expect(app.getByRole('checkbox', { name: todo })).toHaveAttribute('aria-checked', 'true');
  });
}, TIMEOUT);

test('custom reward costs 10 gold and fails when short', async ({ home }) => {
  await withApp(home, async ({ app }) => {
    await registerUser(app, 'g');
    const reward = 'Movie night';
    await quickAdd(app, 'Reward', reward);
    // A new reward costs 10 gold.
    const buy = app.getByRole('button', { name: `${reward}, 10 Gold` });
    await expect(buy).toBeVisible();

    // Setup: at least 10 gold, earned by scoring To Do's through the API.
    const gp = await raiseGold(app, 10);
    expect(gp).toBeGreaterThanOrEqual(10);
    expect(gp).toBeLessThan(20);

    const shown = await shownGold(app);
    await buy.click();
    await expect.poll(() => shownGold(app)).toBe(shown - 10);
    expect((await getUser(app)).stats.gp).toBeCloseTo(gp - 10, 6);

    // Now less than 10: refused, with a notice, and the gold stays.
    const left = (await getUser(app)).stats.gp;
    expect(left).toBeLessThan(10);
    await buy.click();
    await expect(app.getByText('Not Enough Gold')).toBeVisible();
    expect(await shownGold(app)).toBe(Math.floor(left));
    expect((await getUser(app)).stats.gp).toBeCloseTo(left, 6);

    // Boundary: exactly 10 buys it and leaves 0 (gold set through PUT /user, which upstream allows for stats).
    await api(app, 'PUT', '/api/v3/user', { 'stats.gp': 10 });
    await sync(app);
    await expect.poll(() => shownGold(app)).toBe(10);
    await buy.click();
    await expect.poll(() => shownGold(app)).toBe(0);
    expect((await getUser(app)).stats.gp).toBe(0);
  });
}, TIMEOUT);

test('checklist and tag filter', async ({ home }) => {
  await withApp(home, async ({ app }) => {
    await registerUser(app, 'c');
    const todo = 'Pack for the trip';
    const other = 'Water the plants';
    const tag = uniqueName('tag');
    await quickAdd(app, 'To Do', todo);
    await quickAdd(app, 'To Do', other);

    await app.getByRole('heading', { name: todo, level: 3 }).click();
    const editor = dialog(app);
    await expect(editor.getByRole('button', { name: 'Save' })).toBeVisible();
    // Two checklist items, each added with Enter (patches 0017 and 0018: the dialog stays open).
    const item = editor.getByRole('textbox', { name: 'New checklist item' });
    await item.fill('Passport');
    await item.press('Enter');
    await item.fill('Charger');
    await item.press('Enter');
    await expect(item).toHaveValue('');
    await expect(editor.getByRole('button', { name: 'Save' })).toBeVisible();
    // A new tag: typed in the tag search and added with Enter.
    await editor.getByRole('button', { name: 'Add tags...' }).click();
    const search = editor.getByRole('textbox', { name: 'Enter a tag' });
    await search.fill(tag);
    await search.press('Enter');
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(dialog(app)).toHaveCount(0);

    // Saved with both checklist items and the tag.
    const saved = (await api<{ text: string; checklist: { text: string }[]; tags: string[] }[]>(app, 'GET',
      '/api/v3/tasks/user?type=todos')).find(task => task.text === todo);
    expect(saved?.checklist.map(entry => entry.text)).toEqual(['Passport', 'Charger']);
    expect(saved?.tags).toHaveLength(1);

    // Filter by the new tag: only the tagged task is left.
    await app.getByRole('button', { name: 'Tags', exact: true }).click();
    await app.getByText(tag, { exact: true }).click();
    await expect(app.getByRole('heading', { name: todo, level: 3 })).toBeVisible();
    await expect(app.getByRole('heading', { name: other, level: 3 })).toHaveCount(0);
    await expect(app.getByRole('heading', { name: 'Join Habitica (Check me off!)', level: 3 })).toHaveCount(0);
  });
}, TIMEOUT);

test('party chat visible from a second window', async ({ home }) => {
  await withApp(home, async session => {
    const { app } = session;
    const { username } = await registerUser(app, 'p');
    await app.getByRole('link', { name: 'Party', exact: true }).click();
    await dialog(app).getByRole('button', { name: 'Create a Party' }).click();
    await expect(app.getByRole('heading', { name: `${username}'s Party`, level: 1 })).toBeVisible({ timeout: 30_000 });
    // The party tour's tooltip (patch 0016), then the community guidelines.
    await dismissTour(app);
    await app.getByRole('button', { name: 'I agree to follow the Community Guidelines' }).click();

    const message = `Hello party ${uniqueName('m')}`;
    await app.getByRole('textbox', { name: 'Type your message to Party members here' }).fill(message);
    await app.getByRole('button', { name: 'Send' }).click();
    await expect(app.getByText(message, { exact: true })).toBeVisible();

    const second = await openSecondWindow(session);
    await expect(second.getByText(`@${username}`)).toBeVisible({ timeout: 60_000 });
    await second.getByRole('link', { name: 'Party', exact: true }).click();
    await expect(second.getByRole('heading', { name: `${username}'s Party`, level: 1 })).toBeVisible();
    await expect(second.getByText(message, { exact: true })).toBeVisible();
  });
}, TIMEOUT);

test('clear completed todos asks and clears', async ({ home }) => {
  await withApp(home, async ({ app }) => {
    await registerUser(app, 'd');
    const todo = 'Old errand';
    await quickAdd(app, 'To Do', todo);
    const goldBefore = await shownGold(app);
    await app.getByRole('checkbox', { name: todo }).click();
    await expect(app.getByRole('checkbox', { name: todo })).toHaveCount(0);
    // Wait for the server's answer (the gold goes up) before listing the completed To Do's.
    await expect.poll(() => shownGold(app)).toBeGreaterThan(goldBefore);
    await closeDialogs(app);

    await app.getByRole('button', { name: 'Complete', exact: true }).click();
    await expect(app.getByRole('checkbox', { name: todo })).toHaveAttribute('aria-checked', 'true');
    // A full reload of the tasks (Sync) keeps the completed To Do in the list (patch 0021).
    await sync(app);
    await new Promise(resolve => setTimeout(resolve, 2000));
    await expect(app.getByRole('checkbox', { name: todo })).toHaveAttribute('aria-checked', 'true');

    // The confirm box (patch 0005; drawn thanks to patch 0015): Cancel keeps the To Do.
    const question = "Are you sure you want to delete your completed To Do's?";
    await app.getByRole('button', { name: 'Delete Completed' }).click();
    await expect(dialog(app).getByText(question)).toBeVisible();
    await dialog(app).getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog(app)).toHaveCount(0);
    await expect(app.getByRole('checkbox', { name: todo })).toBeVisible();

    // OK deletes it.
    await app.getByRole('button', { name: 'Delete Completed' }).click();
    await expect(dialog(app).getByText(question)).toBeVisible();
    await dialog(app).getByRole('button', { name: 'OK' }).click();
    await expect(app.getByRole('checkbox', { name: todo })).toHaveCount(0);
    expect(await api<unknown[]>(app, 'GET', '/api/v3/tasks/user?type=completedTodos')).toEqual([]);
  });
}, TIMEOUT);

test('a party invitation is accepted from the notifications', async ({ home }) => {
  await withApp(home, async ({ app }) => {
    const { username } = await registerUser(app, 'i');
    // Another player creates a party and invites this user (through the API, with that player's credentials).
    const leader = await registerByApi(app, 'l');
    const partyName = `Party ${uniqueName('n')}`;
    const party = await api<{ _id: string }>(app, 'POST', '/api/v3/groups',
      { type: 'party', privacy: 'private', name: partyName }, leader);
    await api(app, 'POST', `/api/v3/groups/${party._id}/invite`, { usernames: [username] }, leader);

    await sync(app);
    await app.getByRole('button', { name: 'Notifications' }).click();
    await expect(app.getByText(partyName)).toBeVisible();
    await app.getByRole('button', { name: 'Accept' }).click();
    await expect.poll(async () => (await getUser(app)).party._id).toBe(party._id);
    // Accepting opens the party's page.
    await expect(app.getByRole('heading', { name: partyName, level: 1 })).toBeVisible({ timeout: 30_000 });
  });
}, TIMEOUT);

test('choosing a class at level 10', async ({ home }) => {
  await withApp(home, async ({ app }) => {
    await registerUser(app, 'k');
    // Setup: level 10 through PUT /user (upstream lets a user set stats.lvl).
    await api(app, 'PUT', '/api/v3/user', { 'stats.lvl': 10 });
    await sync(app);
    const chooser = dialog(app);
    await expect(chooser.getByRole('heading', { name: 'Choose your Class' })).toBeVisible({ timeout: 30_000 });
    await chooser.getByRole('button', { name: /^Select / }).click();
    await expect.poll(async () => (await getUser(app)).flags.classSelected).toBe(true);
    expect((await getUser(app)).stats.class).toBe('warrior');
    await expect(app.getByText('Level 10 Warrior')).toBeVisible();
  });
}, TIMEOUT);

// ---- The system agent's actions ----
//
// In this file, not one of its own: `acdev test` runs files side by side, and two files of one project rebuilding
// its acdev dev copy at the same time break each other's sessions.
//
// The app actions (the "actions" in acde.config.jsonc, answered by the page: patch 0022's
// upstream/website/client/src/libs/acdeActions.js), called the way the system agent calls them (acde.action, what
// `acdev action` and the MCP tool use), against a session started like every other e2e test (see e2e/helpers.ts).
// The handlers' logic is unit tested against a fake API (test/actions.test.ts); here the same handlers run in the
// real page runtime against the real Habitica API with the signed-in user's credentials, and what they change shows
// in the open window. A fresh account also gets Habitica's example tasks, so lists are checked for this test's own
// tasks, not for exact totals.
const ACTIONS_TIMEOUT = 300_000;

type Answer = { ok?: true; output?: any; approved?: boolean; error?: { code: string; message: string } };

test('the task actions answer as the system agent and change the open window', async ({ home }) => {
  const session = await launchApp(home);
  try {
    const { acde, app } = session;
    const act = (name: string, args: Record<string, unknown> = {}) => acde.action('habitica', name, args) as Promise<Answer>;
    const errorOf = async (name: string, args: Record<string, unknown> = {}) => (await act(name, args)).error;

    // Nobody is signed in yet: the action refuses cleanly, without a single API call.
    const signedOut = await act('get_stats');
    expect(signedOut).toMatchObject({ error: { code: 'signed_out' } });

    const { username } = await registerUser(app, 'a');
    const stats = await act('get_stats');
    expect(stats).toMatchObject({ ok: true, output: { username, level: 1, inParty: false } });
    expect(typeof stats.output.displayName).toBe('string');

    // Bad arguments and an unknown name are refused without a call to Habitica.
    expect((await errorOf('create_task', { type: 'quest', text: 'x' }))?.code).toBe('invalid');
    expect((await errorOf('create_task', { type: 'todo', text: ' ' }))?.code).toBe('invalid');
    expect((await errorOf('list_tasks', { type: 'nope' }))?.code).toBe('invalid');
    expect((await errorOf('score_task', { task: 'x', direction: 'sideways' }))?.code).toBe('invalid');
    expect((await errorOf('score_task', { task: 'no such task' }))?.code).toBe('not_found');
    expect((await errorOf('no_such_action'))?.code).toBe('no_action');

    // create_task: a hard To Do, a habit, a reward — the To Do shows in the open window (the handler refreshes it).
    const todo = `Ship the report ${uniqueName('t')}`;
    const rewardText = `Coffee ${uniqueName('r')}`;
    const habitText = `Drink water ${uniqueName('h')}`;
    const created = await act('create_task', { type: 'todo', text: todo, notes: 'by Friday', difficulty: 'hard' });
    expect(created).toMatchObject({ ok: true, output: { task: { type: 'todo', text: todo, notes: 'by Friday', difficulty: 'hard', completed: false } } });
    const todoId = created.output!.task.id;
    await expect(app.getByRole('heading', { name: todo, level: 3 })).toBeVisible({ timeout: 30_000 });
    await act('create_task', { type: 'habit', text: habitText });
    await act('create_task', { type: 'reward', text: rewardText, cost: 2 });

    // list_tasks: this test's own task is in the To Do's list (a fresh account also has example tasks).
    const todos = await act('list_tasks', { type: 'todo' });
    const listed = todos.output.tasks.filter((t: any) => t.id === todoId);
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: todoId, type: 'todo', text: todo, difficulty: 'hard', completed: false });

    // score_task by name (case does not matter): the To Do is completed, the stats in the answer match the top bar.
    const expBefore = await shownExp(app);
    const scored = await act('score_task', { task: `  ${todo.toUpperCase()} ` });
    expect(scored).toMatchObject({ ok: true, output: { direction: 'up', task: { id: todoId, text: todo } } });
    expect(scored.output.stats.exp).toBeGreaterThan(expBefore);
    expect(scored.output.stats.gold).toBeGreaterThan(0);
    await closeDialogs(app);
    const after = (await act('list_tasks', { type: 'todo' })).output.tasks;
    expect(after.some((t: any) => t.id === todoId)).toBe(false);
    const completedList = (await act('list_tasks', { type: 'todo', includeCompleted: true })).output.tasks;
    expect(completedList.find((t: any) => t.id === todoId)).toMatchObject({ completed: true });
    // And down opens it again, also by id.
    expect((await act('score_task', { task: todoId, direction: 'down' })).output.task.completed).toBe(false);
    await expect(app.getByRole('checkbox', { name: todo })).toBeVisible({ timeout: 30_000 });
    // Open already: a clean answer (Habitica's API would refuse with a 401 the window shows as an error).
    expect(await errorOf('score_task', { task: todoId, direction: 'down' })).toMatchObject({ code: 'invalid' });

    // buy_reward: refused while the gold does not cover it; bought once it does, and the gold is spent.
    const rewards = await act('list_tasks', { type: 'reward' });
    const reward = rewards.output.tasks.find((t: any) => t.text === rewardText);
    expect(reward).toBeTruthy();
    expect(await errorOf('buy_reward', { reward: reward.text })).toMatchObject({ code: 'not_enough_gold' });
    await raiseGold(app, 10);
    const bought = await act('buy_reward', { reward: reward.text });
    expect(bought).toMatchObject({ ok: true, output: { reward: reward.text, cost: 2 } });
    const goldLeft = bought.output.gold;
    await expect.poll(() => shownGold(app), { timeout: 30_000 }).toBe(Math.floor(goldLeft));
    // A reward is not scored by hand.
    expect(await errorOf('score_task', { task: reward.text })).toMatchObject({ code: 'invalid' });

    // delete_task: gone from the list and from the open window.
    const habits = (await act('list_tasks', { type: 'habit' })).output.tasks;
    const habit = habits.find((t: any) => t.text === habitText);
    const deleted = await act('delete_task', { task: habit.id });
    expect(deleted).toMatchObject({ ok: true, output: { deleted: { id: habit.id, text: habit.text } } });
    await expect(app.getByRole('heading', { name: habit.text, level: 3 })).toHaveCount(0, { timeout: 30_000 });
    expect(await errorOf('delete_task', { task: habit.id })).toMatchObject({ code: 'not_found' });

    expect(unhandled(session)).toEqual([]);
  } catch (error) {
    await keepEvidence(session);
    throw error;
  } finally {
    await session.close();
  }
}, ACTIONS_TIMEOUT);

test('party chat actions: refused without a party, then post and read', async ({ home }) => {
  const session = await launchApp(home);
  try {
    const { acde, app } = session;
    const act = (name: string, args: Record<string, unknown> = {}) => acde.action('habitica', name, args) as Promise<Answer>;

    // Suffixes are unique within this file: the users share one run id (uniqueName), and 'c' is the party test's.
    const { username } = await registerUser(app, 'y');
    expect((await act('read_party_chat')).error?.code).toBe('no_party');
    expect((await act('post_party_chat', { message: 'hi' })).error?.code).toBe('no_party');
    expect((await act('post_party_chat', { message: ' ' })).error?.code).toBe('invalid');

    // A party of the signed-in user (what the window's "Create a Party" button does), then chat through the actions.
    await api(app, 'POST', '/api/v3/groups', { type: 'party', privacy: 'private', name: `Party ${username}` });
    expect((await act('get_stats')).output.inParty).toBe(true);

    const first = `Hello party ${uniqueName('m')}`;
    const posted = await act('post_party_chat', { message: first });
    expect(posted).toMatchObject({ ok: true, output: { text: first } });
    expect(posted.output.timestamp).toBeGreaterThan(0);
    const second = `Second message ${uniqueName('m')}`;
    expect((await act('post_party_chat', { message: second })).ok).toBe(true);
    const read = await act('read_party_chat', { limit: 2 });
    expect(read.output.messages.map((m: any) => m.text)).toEqual([second, first]);
    expect(read.output.messages.every((m: any) => typeof m.from === 'string' && m.from.length > 0)).toBe(true);

    expect(unhandled(session)).toEqual([]);
  } catch (error) {
    await keepEvidence(session);
    throw error;
  } finally {
    await session.close();
  }
}, ACTIONS_TIMEOUT);
