// Thin backend: finds MongoDB, prepares the data directory and the environment, then runs upstream Habitica's own
// (Babel-built) server from the shipped upstream/ directory. Without a usable MongoDB it serves a setup page instead.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { habiticaEnv } from './backend/env';
import { findMongo, probe, withDefaultDb, type ProbeResult } from './backend/mongo';
import { dataDir, upstreamRoot } from './backend/paths';
import { redact, serveSetup } from './backend/setup-page';
import { loadSecrets, loadSettings, saveSettings, type Secrets } from './backend/state';

// Log, never exit: a crash loop would make the runtime stop restarting the backend (4 crashes a minute).
process.on('unhandledRejection', reason => console.error('[habitica] unhandled rejection:', reason));
process.on('uncaughtException', error => console.error('[habitica] uncaught exception:', error));

export function ensureDirs(dir: string): void {
  mkdirSync(join(dir, 'content_cache'), { recursive: true });
}

// A path the bundler cannot follow: upstream stays out of server.js and is loaded from the shipped files.
function importAtRuntime(...parts: string[]): Promise<Record<string, unknown>> {
  const url = pathToFileURL(join(...parts)).href;
  return import(url);
}

async function retry(dir: string, uri?: string): Promise<ProbeResult> {
  if (!uri) return findMongo(loadSettings(dir));
  const full = withDefaultDb(uri);
  const r = await probe(full);
  if (r.ok) saveSettings(dir, { ...loadSettings(dir), mongoUri: full });
  return r;
}

// Runs upstream's server in this process. process.env must be complete before the first upstream import: modules
// read nconf (and so the environment) at load time.
async function startHabitica(dir: string, secrets: Secrets, uri: string) {
  console.log(`[habitica] MongoDB at ${redact(uri)}`);
  Object.assign(process.env, habiticaEnv(secrets, uri, dir));
  const built = join(upstreamRoot(), 'website', 'transpiled-babel');
  try {
    const nconf = await importAtRuntime(built, 'libs', 'setupNconf.js');
    const fn = typeof nconf.default === 'function' ? nconf.default : (nconf.default as { default: unknown }).default;
    (fn as () => void)();
    await importAtRuntime(built, 'server.js');
  } catch (error) {
    // Upstream failed to load (a bug or a broken package, not a passing condition): say so and stop.
    console.error('[habitica] failed to load the Habitica server:', error);
    process.exit(1);
  }
}

async function main() {
  const dir = dataDir();
  ensureDirs(dir);
  const secrets = loadSecrets(dir);
  const mongo = await findMongo(loadSettings(dir));
  if (mongo.ok) return startHabitica(dir, secrets, mongo.uri);
  console.error(`[habitica] no usable MongoDB: ${mongo.reason}: ${redact(mongo.detail)}`);
  // Once a retry succeeds the setup page steps aside and Habitica starts here, on the same port: no restart needed.
  serveSetup(mongo, uri => retry(dir, uri), uri => startHabitica(dir, secrets, uri));
}

await main();
