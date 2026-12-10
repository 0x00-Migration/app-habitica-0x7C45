// Thin backend: finds MongoDB, prepares the data directory and the environment, then runs upstream Habitica's own
// (Babel-built) server from the shipped upstream/ directory. Without a usable MongoDB it serves a setup page instead.
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { handleArt, interceptRequests } from './backend/art-proxy';
import { habiticaEnv } from './backend/env';
import { shouldExitOnError } from './backend/fatal';
import { candidateUris, findMongo, retryMongo, withSelectionTimeout } from './backend/mongo';
import { handleOffline } from './backend/offline-page';
import { dataDir, upstreamRoot } from './backend/paths';
import { redact, serveSetup } from './backend/setup-page';
import { closeServer, isClosedClientError, makeShutdown, type ClosableServer } from './backend/shutdown';
import { serveStarting, startingHtml } from './backend/starting-page';
import { loadSecrets, loadSettings, type Secrets } from './backend/state';

// Requests in flight get this long to finish on shutdown; the whole shutdown at most SHUTDOWN_LIMIT_MS (the runtime
// sends SIGKILL 3 s after SIGTERM).
const DRAIN_MS = 2000;
const SHUTDOWN_LIMIT_MS = 2700;

// What serves now: the setup page, then Habitica. Replaced as the backend moves from one to the other.
let stopCurrent: () => Promise<void> = async () => {};

const shutdown = makeShutdown({ stop: () => stopCurrent(), limitMs: SHUTDOWN_LIMIT_MS });

function onUnhandledRejection(reason: unknown) {
  // Closing MongoDB rejects the queries still running (ones upstream starts at load time and does not await): expected
  // once the shutdown has begun.
  if (shutdown.started && isClosedClientError(reason)) {
    console.log(`[habitica] shutdown: a MongoDB query was cut off (${(reason as Error).message})`);
    return;
  }
  console.error('[habitica] unhandled rejection:', reason);
}

// The HTTP server that serves now (setup page or upstream's). Once it listens, errors are logged and never exit: a
// crash loop would make the runtime stop restarting the backend (4 crashes a minute). Before that (a failed listen,
// say) nothing can serve the window, so the process exits and the runtime restarts it.
let serving: { listening: boolean } | undefined;

function onUncaughtException(error: unknown) {
  console.error('[habitica] uncaught exception:', error);
  if (shouldExitOnError(serving)) {
    console.error('[habitica] not listening yet: exiting so the runtime restarts the backend');
    process.exit(1);
  }
}

process.on('unhandledRejection', onUnhandledRejection);
process.on('uncaughtException', onUncaughtException);
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));

// The listeners upstream modules add to process for `event` while `load` runs are removed again: see startHabitica.
async function withoutNewListeners<T>(event: 'SIGTERM' | 'unhandledRejection', load: () => Promise<T>): Promise<T> {
  const before = new Set(process.listeners(event));
  try {
    return await load();
  } finally {
    for (const listener of process.listeners(event)) {
      if (!before.has(listener)) process.removeListener(event, listener as (...args: unknown[]) => void);
    }
  }
}

export function ensureDirs(dir: string): void {
  mkdirSync(join(dir, 'content_cache'), { recursive: true });
}

// A path the bundler cannot follow: upstream stays out of server.js and is loaded from the shipped files.
function importAtRuntime(...parts: string[]): Promise<Record<string, unknown>> {
  const url = pathToFileURL(join(...parts)).href;
  return import(url);
}

// Runs upstream's server in this process. process.env must be complete before the first upstream import: modules
// read nconf (and so the environment) at load time.
async function startHabitica(dir: string, secrets: Secrets, uri: string) {
  console.log(`[habitica] MongoDB at ${redact(uri)}`);
  Object.assign(process.env, habiticaEnv(secrets, withSelectionTimeout(uri), dir));
  const built = join(upstreamRoot(), 'website', 'transpiled-babel');
  // The same mongoose instance upstream uses (resolved from upstream's own files).
  const mongoose = createRequire(join(built, 'server.js'))('mongoose') as {
    disconnect(): Promise<void>;
    connection: { readyState: number };
  };
  let server: ClosableServer | undefined;
  stopCurrent = async () => {
    if (server) {
      const drained = await closeServer(server, DRAIN_MS);
      if (drained === 'cut') console.log(`[habitica] shutdown: requests still open after ${DRAIN_MS} ms were cut`);
    }
    await mongoose.disconnect();
  };
  try {
    const nconf = await importAtRuntime(built, 'libs', 'setupNconf.js');
    const fn = typeof nconf.default === 'function' ? nconf.default : (nconf.default as { default: unknown }).default;
    (fn as () => void)();
    // upstream's server.js installs its own SIGTERM handler: it closes the HTTP server, then disconnects mongoose and
    // exits without waiting for the requests in flight, and does nothing on SIGINT. Ours above replaces it (drain,
    // then disconnect), so upstream's is taken off again instead of racing ours. Upstream's logger adds an
    // unhandledRejection listener too; it would log the same rejections ours already logs (and log the expected
    // cut-off queries during shutdown as errors), so it is removed as well.
    const mod = await withoutNewListeners('SIGTERM', () =>
      withoutNewListeners('unhandledRejection', () => importAtRuntime(built, 'server.js')));
    server = upstreamServer(mod);
    serving = server as unknown as { listening: boolean } | undefined;
    if (!server) console.error('[habitica] upstream server.js exports no HTTP server; shutdown will not drain requests');
    // Ahead of upstream's Express app: /habitica-assets/* (art streamed from the S3 bucket, patch 0011), and the page
    // itself while the MongoDB connection is down (see offline-page.ts). readyState 0 is "disconnected": mongoose
    // reports it once the driver has lost MongoDB, and returns to 1 when it is back. Not 2 ("connecting"): upstream
    // starts connecting before it listens, so the app's first window may load while the connection is still coming up.
    else {
      interceptRequests(server as unknown as Parameters<typeof interceptRequests>[0],
        (req, res) => handleArt(req, res) || handleOffline(req, res, () => mongoose.connection.readyState !== 0));
    }
  } catch (error) {
    // Upstream failed to load (a bug or a broken package, not a passing condition): say so and stop.
    console.error('[habitica] failed to load the Habitica server:', error);
    process.exit(1);
  }
}

// server.js ends with `exports.default = server`; depending on interop the namespace's default is that server or the
// module.exports object holding it.
function upstreamServer(mod: Record<string, unknown>): ClosableServer | undefined {
  const isServer = (v: unknown): v is ClosableServer =>
    !!v && typeof (v as ClosableServer).close === 'function' && typeof (v as { listen?: unknown }).listen === 'function';
  const d = mod.default;
  if (isServer(d)) return d;
  const inner = (d as { default?: unknown } | undefined)?.default;
  return isServer(inner) ? inner : undefined;
}

// How long the starting page waits for the window's first request before the blocking load of upstream's server
// begins (the window normally asks within a few hundred milliseconds of the backend's start).
const FIRST_PAGE_WAIT_MS = 2000;

// The client's action handlers (patch 0022), shipped as source (backend.files) for the starting page to answer
// actions with while Habitica starts. Without it the starting page only shows.
function actionHandlersSource(): string | undefined {
  try {
    return readFileSync(join(upstreamRoot(), 'website', 'client', 'src', 'libs', 'acdeActions.js'), 'utf8');
  } catch (error) {
    console.error('[habitica] the starting page will not answer actions:', (error as Error).message);
    return undefined;
  }
}

async function main() {
  const dir = dataDir();
  // At once, before anything slow: the window gets the starting page (see starting-page.ts) instead of staying off the
  // screen until Habitica listens.
  const starting = serveStarting(undefined, startingHtml(actionHandlersSource()));
  serving = starting.server;
  starting.server.once('error', error => onUncaughtException(error));
  stopCurrent = () => starting.close();
  ensureDirs(dir);
  const secrets = loadSecrets(dir);
  const settings = loadSettings(dir);
  const mongo = await findMongo(settings, candidateUris(settings, dir));
  // Let the window have its page first: loading upstream's server blocks this process for several seconds. Then free
  // the port for whichever server comes next; the starting page reloads into it by itself.
  await starting.pageServed(FIRST_PAGE_WAIT_MS);
  await starting.close();
  if (mongo.ok) return startHabitica(dir, secrets, mongo.uri);
  console.error(`[habitica] no usable MongoDB: ${mongo.reason}: ${redact(mongo.detail)}`);
  // Once a retry succeeds the setup page steps aside and Habitica starts here, on the same port: no restart needed.
  const setup = serveSetup(mongo, uri => retryMongo(dir, uri), uri => startHabitica(dir, secrets, uri));
  serving = setup;
  // A failed listen (port taken, no permission) is an 'error' event: with no listener it would only be logged above.
  setup.once('error', error => onUncaughtException(error));
  stopCurrent = async () => { await closeServer(setup, DRAIN_MS); };
}

await main();
