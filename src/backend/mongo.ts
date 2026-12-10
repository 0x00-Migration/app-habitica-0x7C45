// Finding a usable MongoDB: reachable, a replica set member (Habitica uses transactions), and primary.
//
// The driver is the one upstream already ships (a dependency of its mongoose), loaded at run time from
// <upstream>/node_modules so acdev does not bundle a second copy into server.js.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { upstreamRoot } from './paths';
import { loadSettings, saveSettings, type Settings } from './state';

export type FailureReason = 'unreachable' | 'not-replica-set' | 'not-primary' | 'auth';
export type ProbeResult = { ok: true; uri: string } | { ok: false; reason: FailureReason; detail: string };

export const SOCKET_URI = 'mongodb://%2Ftmp%2Fmongodb-27017.sock/habitica?directConnection=true';
export const TCP_URI = 'mongodb://127.0.0.1:27017/habitica?directConnection=true';

// The socket mongod makes with --unixSocketPrefix <the app's data directory>. On Dopame OS each window's backend runs in
// a sandbox with its own network namespace (only lo) and its own /tmp: the system's mongod on 127.0.0.1:27017 or
// /tmp/mongodb-27017.sock is not reachable from it, but the app's data directory is the same directory inside and
// outside the sandbox, and a Unix socket in it connects through (checked in the Dopame OS guest). Tried first.
export function dataDirSocketUri(dir: string): string {
  return `mongodb://${encodeURIComponent(join(dir, 'mongodb-27017.sock'))}/habitica?directConnection=true`;
}
const DEFAULT_DB = 'habitica';
const INITIATE_WAIT_MS = 15_000;

// Adds the database name when a URI has none (mongoose would otherwise use "test").
export function withDefaultDb(uri: string): string {
  const m = /^(mongodb(?:\+srv)?:\/\/[^/?]*)(\/?)([^?]*)(\?.*)?$/.exec(uri);
  if (!m || m[3]) return uri;
  return `${m[1]}/${DEFAULT_DB}${m[4] ?? ''}`;
}

// Adds directConnection=true to a plain single-host mongodb:// URI that names neither directConnection nor
// replicaSet. Without it the driver discovers the replica set and then connects to the member hosts from the replica
// set config. After a bare rs.initiate() in docker, that host is the container's hostname, which the host machine
// cannot resolve, so server selection times out on a server that is fine. +srv and multi-host URIs are left alone:
// they ask for discovery on purpose.
export function withDirectConnection(uri: string): string {
  const m = /^(mongodb:\/\/[^/?]*)(\/[^?]*)?(?:\?(.*))?$/.exec(uri);
  if (!m) return uri;
  const hosts = m[1].slice('mongodb://'.length).replace(/^.*@/, '');
  if (hosts.includes(',')) return uri;
  const query = m[3] ?? '';
  if (/(^|&)(directConnection|replicaSet)=/i.test(query)) return uri;
  const params = query ? `${query}&directConnection=true` : 'directConnection=true';
  return `${m[1]}${m[2] ?? '/'}?${params}`;
}

// How long a MongoDB operation of Habitica's waits for a usable server before it fails (the driver's default is
// 30 s). While MongoDB is down, every request of the page waits this long and then gets an error the page shows
// ("An unexpected error occurred."); 30 s of a page that does nothing reads as a hang. A local single-node replica
// set answers in milliseconds when it is up, so 5 s only cuts the wait when it is not.
export const SELECTION_TIMEOUT_MS = 5000;

// Adds serverSelectionTimeoutMS to the URI Habitica connects with, unless the URI sets it already.
export function withSelectionTimeout(uri: string, ms = SELECTION_TIMEOUT_MS): string {
  const [base, query = ''] = uri.split(/\?(.*)/s, 2);
  if (/(^|&)serverSelectionTimeoutMS=/i.test(query)) return uri;
  const params = query ? `${query}&serverSelectionTimeoutMS=${ms}` : `serverSelectionTimeoutMS=${ms}`;
  return `${base}${base.includes('/', base.indexOf('//') + 2) ? '' : '/'}?${params}`;
}

// A URI as typed by the user or saved in settings.json, made ready to use.
export function normalizeUri(uri: string): string {
  return withDirectConnection(withDefaultDb(uri.trim()));
}

export function candidateUris(settings: Settings, dir?: string): string[] {
  const uris = [SOCKET_URI, TCP_URI];
  if (dir) uris.unshift(dataDirSocketUri(dir));
  if (settings.mongoUri) uris.unshift(normalizeUri(settings.mongoUri));
  return [...new Set(uris)];
}

// Untyped on purpose: the driver is loaded from upstream at run time.
type Driver = { MongoClient: new (uri: string, options: Record<string, unknown>) => any };
let driver: Driver | undefined;

function loadDriver(): Driver {
  if (driver) return driver;
  const root = upstreamRoot();
  for (const from of [join(root, 'package.json'), join(root, 'node_modules', 'mongoose', 'package.json')]) {
    try {
      driver = createRequire(from)('mongodb') as Driver;
      return driver;
    } catch {
      // try the next place
    }
  }
  throw new Error(`MongoDB driver not found under ${root}/node_modules`);
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function isAuthError(e: unknown): boolean {
  const err = e as { code?: number; codeName?: string; message?: string };
  return (
    err?.code === 18 || // AuthenticationFailed
    err?.code === 13 || // Unauthorized
    err?.codeName === 'AuthenticationFailed' ||
    err?.codeName === 'Unauthorized' ||
    /auth(entication)? failed|requires authentication|not authorized/i.test(err?.message ?? '')
  );
}

function failure(reason: FailureReason, detail: string): ProbeResult {
  return { ok: false, reason, detail };
}

export async function probe(uri: string, timeoutMs = 2000): Promise<ProbeResult> {
  return probeOnce(uri, timeoutMs, true);
}

// mongodb://%2Fpath%2Fto.sock/... -> /path/to.sock
function socketPath(uri: string): string | undefined {
  const m = /^mongodb:\/\/(?:[^@/]*@)?(%2F[^/?,]*)/i.exec(uri);
  return m ? decodeURIComponent(m[1]) : undefined;
}

async function probeOnce(uri: string, timeoutMs: number, mayInitiate: boolean): Promise<ProbeResult> {
  const sock = socketPath(uri);
  if (sock && !existsSync(sock)) return failure('unreachable', `no socket at ${sock}`); // skip the selection timeout
  let client: any;
  try {
    const { MongoClient } = loadDriver();
    client = new MongoClient(uri, {
      serverSelectionTimeoutMS: timeoutMs,
      connectTimeoutMS: timeoutMs,
      socketTimeoutMS: timeoutMs + 1000,
      maxPoolSize: 1,
    });
  } catch (e) {
    return failure('unreachable', `invalid connection string: ${message(e)}`);
  }
  try {
    try {
      await client.connect();
    } catch (e) {
      return isAuthError(e) ? failure('auth', message(e)) : failure('unreachable', message(e));
    }
    const admin = client.db('admin');
    const hello = await admin.command({ hello: 1 });

    if (hello.msg === 'isdbgrid') return { ok: true, uri }; // mongos: transactions work through it
    if (!hello.setName) {
      if (hello.isreplicaset && mayInitiate) {
        const initiated = await initiate(admin);
        if (!initiated.ok) return initiated;
        return probeOnce(uri, timeoutMs, false);
      }
      if (hello.isreplicaset) return failure('not-replica-set', 'started with --replSet but the replica set is not initialized');
      return failure('not-replica-set', 'MongoDB was started without --replSet');
    }
    if (!hello.isWritablePrimary) {
      const where = hello.primary ? `; the primary is ${hello.primary}` : '';
      return failure('not-primary', `member of replica set "${hello.setName}" but not primary${where}`);
    }
    // hello needs no login: make sure we may actually use the database.
    await client.db().command({ listCollections: 1, nameOnly: true, authorizedCollections: true });
    return { ok: true, uri };
  } catch (e) {
    return isAuthError(e) ? failure('auth', message(e)) : failure('unreachable', message(e));
  } finally {
    await client.close().catch(() => {});
  }
}

// The server runs with --replSet but nobody ran rs.initiate(): do it for the user, as a single member on this
// machine, with the replica set name and port the server was started with.
async function initiate(admin: any): Promise<ProbeResult> {
  let name: string;
  let port: number;
  try {
    const opts = await admin.command({ getCmdLineOpts: 1 });
    name = opts?.parsed?.replication?.replSetName ?? opts?.parsed?.replication?.replSet;
    port = Number(opts?.parsed?.net?.port ?? 27017);
    if (!name) return failure('not-replica-set', 'started with --replSet but the replica set name is unknown');
  } catch (e) {
    if (isAuthError(e)) return failure('auth', message(e));
    return failure('not-replica-set', `replica set not initialized and its options are unreadable: ${message(e)}`);
  }
  console.log(`[habitica] initiating replica set "${name}" with member 127.0.0.1:${port}`);
  try {
    await admin.command({ replSetInitiate: { _id: name, members: [{ _id: 0, host: `127.0.0.1:${port}` }] } });
  } catch (e) {
    // AlreadyInitialized (23): someone else did it meanwhile, fine.
    if ((e as { code?: number }).code !== 23) {
      if (isAuthError(e)) return failure('auth', message(e));
      return failure('not-replica-set', `rs.initiate() failed: ${message(e)}`);
    }
  }
  const deadline = Date.now() + INITIATE_WAIT_MS;
  while (Date.now() < deadline) {
    try {
      const h = await admin.command({ hello: 1 });
      if (h.isWritablePrimary) return { ok: true, uri: '' };
    } catch {
      // the connection may drop while the member changes state
    }
    await new Promise(r => setTimeout(r, 250));
  }
  return failure('not-primary', `replica set "${name}" initiated but no primary after ${INITIATE_WAIT_MS / 1000} s`);
}

const RANK: Record<FailureReason, number> = { unreachable: 0, 'not-replica-set': 1, 'not-primary': 2, auth: 3 };

// Tries the candidates in order; the first usable one wins, otherwise the failure that says the most (a server that
// answers beats one that does not).
export async function findMongo(settings: Settings, uris: string[] = candidateUris(settings)): Promise<ProbeResult> {
  const failures: Extract<ProbeResult, { ok: false }>[] = [];
  for (const uri of uris) {
    const r = await probe(uri);
    if (r.ok) return r;
    failures.push(r);
  }
  if (!failures.length) return failure('unreachable', 'no MongoDB address to try');
  const top = Math.max(...failures.map(f => RANK[f.reason]));
  const best = failures.filter(f => RANK[f.reason] === top);
  return failure(best[0].reason, best.map(f => f.detail).join('; '));
}

// The setup page's Retry. With a URI typed by the user: probe it (normalized) and save it to settings.json only if it
// works. Without one: try every candidate again.
export async function retryMongo(
  dir: string,
  uri?: string,
  probeFn: (uri: string) => Promise<ProbeResult> = probe,
  findFn: (settings: Settings) => Promise<ProbeResult> = s => findMongo(s, candidateUris(s, dir)),
): Promise<ProbeResult> {
  if (!uri) return findFn(loadSettings(dir));
  const full = normalizeUri(uri);
  const r = await probeFn(full);
  if (r.ok) saveSettings(dir, { ...loadSettings(dir), mongoUri: full });
  return r;
}
