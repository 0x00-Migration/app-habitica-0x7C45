// The app's declared actions (acde.config.jsonc "actions"): their names live in three places that
// test/actions.test.ts keeps in step — the declarations there, the page's handlers (patch 0022's
// upstream/website/client/src/libs/acdeActions.js, registered from the client's main.js) and this list.
//
// The backend's own pages use this copy: while Habitica is not running — the MongoDB setup page, or the offline
// notice while MongoDB is down — the window shows one of them instead of the client, which registers no handlers, so
// an agent's call would only time out (no_handler). notRunningActionsScript() gives those pages a
// <script type="module"> that answers every action with a clean error instead; importing acde:actions like the client
// does, and giving up where that module does not exist (a plain browser).
export const ACTION_NAMES = [
  'list_tasks', 'create_task', 'score_task', 'buy_reward', 'get_stats',
  'read_party_chat', 'post_party_chat', 'delete_task',
] as const;

export type ActionName = (typeof ACTION_NAMES)[number];

// The script for a page the backend serves while Habitica is not running: every action answers with this one error.
export function notRunningActionsScript(message: string): string {
  return `<script type="module">
try {
  const { actions } = await import('acde:actions');
  for (const name of ${JSON.stringify(ACTION_NAMES)}) {
    actions.handle(name, () => ({ error: { code: 'habitica_not_running', message: ${JSON.stringify(message)} } }));
  }
} catch (e) { /* not the Dopame OS page runtime: nothing to answer */ }
</script>`;
}

export const SETUP_NOT_RUNNING = 'Habitica has not started yet: it is still waiting for MongoDB, which it keeps its data in. '
  + 'Start it as described in the Habitica window (the app tries again by itself every few seconds), then try again.';
export const OFFLINE_NOT_RUNNING = 'Habitica is running, but its MongoDB has just stopped or is unreachable; it reconnects '
  + 'by itself as soon as MongoDB is back. Try again in a moment.';
