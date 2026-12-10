// probe/findMongo against the dev MongoDB from scripts/dev-mongo.sh (docker). The DB tests skip when docker or the
// dev MongoDB is unavailable; the auto-initiate test switches the dev MongoDB to --uninitialized and always restores
// the normal mode afterwards.
import { afterAll, describe, expect, test } from 'bun:test';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  candidateUris, dataDirSocketUri, findMongo, normalizeUri, probe, retryMongo, withDefaultDb, withDirectConnection, withSelectionTimeout,
} from '../src/backend/mongo';
import { loadSettings } from '../src/backend/state';

const devMongo = resolve(import.meta.dir, '../scripts/dev-mongo.sh');
const SOCKET_URI = 'mongodb://%2Ftmp%2Fmongodb-27017.sock/habitica?directConnection=true';
const TCP_URI = 'mongodb://127.0.0.1:27017/habitica?directConnection=true';

function sh(args: string[], timeout = 180_000) {
  const r = Bun.spawnSync(args, { stdout: 'pipe', stderr: 'pipe', timeout });
  return { code: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
}
const hasDocker = sh(['docker', 'info'], 15_000).code === 0;
const devUp = hasDocker && sh([devMongo, 'status'], 30_000).code === 0;

async function closedPort(): Promise<number> {
  const srv = createServer();
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as { port: number }).port;
  await new Promise(r => srv.close(r));
  return port;
}

describe('candidateUris', () => {
  test('candidateUris puts settings uri first then socket then tcp', () => {
    expect(candidateUris({ mongoUri: 'mongodb://db.example:27017/mine?authSource=admin&directConnection=true' }))
      .toEqual(['mongodb://db.example:27017/mine?authSource=admin&directConnection=true', SOCKET_URI, TCP_URI]);
    expect(candidateUris({})).toEqual([SOCKET_URI, TCP_URI]);
  });

  test('with the data directory its socket comes right after the saved address', () => {
    const inDir = 'mongodb://%2Fhome%2Ft%2F.local%2Fshare%2Facde%2Fapps%2Fhabitica%2Fmongodb-27017.sock/habitica?directConnection=true';
    expect(dataDirSocketUri('/home/t/.local/share/acde/apps/habitica')).toBe(inDir);
    expect(candidateUris({}, '/home/t/.local/share/acde/apps/habitica')).toEqual([inDir, SOCKET_URI, TCP_URI]);
    expect(candidateUris({ mongoUri: 'mongodb://h:1/x' }, '/home/t/.local/share/acde/apps/habitica'))
      .toEqual(['mongodb://h:1/x?directConnection=true', inDir, SOCKET_URI, TCP_URI]);
  });

  test('a settings uri without a database gets habitica', () => {
    expect(withDefaultDb('mongodb://u:p@h:1')).toBe('mongodb://u:p@h:1/habitica');
    expect(withDefaultDb('mongodb://h:1/?directConnection=true')).toBe('mongodb://h:1/habitica?directConnection=true');
    expect(withDefaultDb('mongodb://h:1?replicaSet=x')).toBe('mongodb://h:1/habitica?replicaSet=x');
    expect(withDefaultDb('mongodb://h:1/other')).toBe('mongodb://h:1/other');
    expect(withDefaultDb('mongodb+srv://c.example/x?retryWrites=true')).toBe('mongodb+srv://c.example/x?retryWrites=true');
  });
});

describe('directConnection', () => {
  test('a plain single-host URI gets directConnection=true', () => {
    expect(withDirectConnection('mongodb://127.0.0.1:27017')).toBe('mongodb://127.0.0.1:27017/?directConnection=true');
    expect(withDirectConnection('mongodb://h:1/habitica')).toBe('mongodb://h:1/habitica?directConnection=true');
    expect(withDirectConnection('mongodb://%2Ftmp%2Fm.sock/habitica')).toBe('mongodb://%2Ftmp%2Fm.sock/habitica?directConnection=true');
  });

  test('credentials and existing query parameters are kept', () => {
    expect(withDirectConnection('mongodb://user:p%40ss@h:1/habitica?authSource=admin&tls=false'))
      .toBe('mongodb://user:p%40ss@h:1/habitica?authSource=admin&tls=false&directConnection=true');
  });

  test('a URI that already has directConnection or replicaSet is unchanged', () => {
    for (const uri of ['mongodb://h:1/x?directConnection=false', 'mongodb://h:1/x?a=1&directConnection=true',
      'mongodb://h:1/x?replicaSet=rs', 'mongodb://u:p@h:1/?authSource=admin&replicaSet=rs0']) {
      expect(withDirectConnection(uri)).toBe(uri);
    }
  });

  test('multi-host and mongodb+srv URIs are unchanged', () => {
    for (const uri of ['mongodb://a:1,b:2/x', 'mongodb://u:p@a:1,b:2/x?authSource=admin', 'mongodb+srv://c.example/x',
      'mongodb+srv://u:p@c.example/x?retryWrites=true']) {
      expect(withDirectConnection(uri)).toBe(uri);
      expect(normalizeUri(uri)).toBe(uri);
    }
  });

  test('normalizeUri adds the database and directConnection', () => {
    expect(normalizeUri(' mongodb://u:p@127.0.0.1:27017 ')).toBe('mongodb://u:p@127.0.0.1:27017/habitica?directConnection=true');
    expect(normalizeUri('mongodb://h:1/?authSource=admin')).toBe('mongodb://h:1/habitica?authSource=admin&directConnection=true');
  });

  test('the settings URI in candidateUris is normalized', () => {
    expect(candidateUris({ mongoUri: 'mongodb://127.0.0.1:27018' })[0]).toBe('mongodb://127.0.0.1:27018/habitica?directConnection=true');
  });

  test('the retry path probes and saves the normalized URI', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'habitica-retry-'));
    try {
      const probed: string[] = [];
      const ok = async (uri: string) => { probed.push(uri); return { ok: true as const, uri }; };
      const r = await retryMongo(dir, 'mongodb://u:p@10.0.0.5:27017', ok, async () => { throw new Error('not used'); });
      expect(r).toEqual({ ok: true, uri: 'mongodb://u:p@10.0.0.5:27017/habitica?directConnection=true' });
      expect(probed).toEqual(['mongodb://u:p@10.0.0.5:27017/habitica?directConnection=true']);
      expect(loadSettings(dir)).toEqual({ mongoUri: 'mongodb://u:p@10.0.0.5:27017/habitica?directConnection=true' });

      // a failing URI is not saved; no URI means trying every candidate again
      const bad = async () => ({ ok: false as const, reason: 'unreachable' as const, detail: 'x' });
      await retryMongo(dir, 'mongodb://other:1', bad);
      expect(loadSettings(dir).mongoUri).toBe('mongodb://u:p@10.0.0.5:27017/habitica?directConnection=true');
      let found: unknown;
      await retryMongo(dir, undefined, bad, async s => { found = s; return bad(); });
      expect(found).toEqual({ mongoUri: 'mongodb://u:p@10.0.0.5:27017/habitica?directConnection=true' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('withSelectionTimeout', () => {
  test('adds serverSelectionTimeoutMS=5000 after the existing parameters', () => {
    expect(withSelectionTimeout(SOCKET_URI))
      .toBe('mongodb://%2Ftmp%2Fmongodb-27017.sock/habitica?directConnection=true&serverSelectionTimeoutMS=5000');
    expect(withSelectionTimeout('mongodb+srv://u:p@c.example/x')).toBe('mongodb+srv://u:p@c.example/x?serverSelectionTimeoutMS=5000');
    expect(withSelectionTimeout('mongodb://h:1')).toBe('mongodb://h:1/?serverSelectionTimeoutMS=5000');
  });

  test('a URI that sets it already is unchanged', () => {
    const uri = 'mongodb://h:1/x?serverSelectionTimeoutMS=20000&directConnection=true';
    expect(withSelectionTimeout(uri)).toBe(uri);
  });
});

describe('probe', () => {
  test('probe unreachable on closed port returns reason unreachable within 3s', async () => {
    const port = await closedPort();
    const t0 = Date.now();
    const r = await probe(`mongodb://127.0.0.1:${port}/habitica?directConnection=true`);
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('unreachable');
  }, 10_000);

  test('findMongo tries every candidate and reports a failure when none answers', async () => {
    const uris = [await closedPort(), await closedPort()].map(p => `mongodb://127.0.0.1:${p}/habitica?directConnection=true`);
    const r = await findMongo({}, uris);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('unreachable');
  }, 10_000);

  test('probe on a missing socket fails fast', async () => {
    const t0 = Date.now();
    const r = await probe('mongodb://%2Fnonexistent%2Fmongodb.sock/habitica?directConnection=true');
    expect(Date.now() - t0).toBeLessThan(500);
    expect(r).toEqual({ ok: false, reason: 'unreachable', detail: 'no socket at /nonexistent/mongodb.sock' });
  });

  test('a malformed uri is reported, not thrown', async () => {
    const r = await probe('not a uri');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('unreachable');
  });

  test.skipIf(!devUp)('probe on dev replica set returns ok', async () => {
    for (const uri of [SOCKET_URI, TCP_URI]) {
      const r = await probe(uri);
      expect(r).toEqual({ ok: true, uri });
    }
    expect(await findMongo({})).toEqual({ ok: true, uri: SOCKET_URI });
  }, 20_000);

  test.skipIf(!devUp)('probe with wrong credentials returns auth', async () => {
    // The dev server has no users: authenticating as anyone fails.
    const r = await probe('mongodb://nobody:wrong@127.0.0.1:27017/habitica?directConnection=true&authSource=admin');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('auth');
  }, 20_000);
});

describe.skipIf(!hasDocker)('probe against other server modes', () => {
  const standalone = 'habitica-test-mongo-standalone';
  afterAll(() => { sh(['docker', 'rm', '-fv', standalone], 60_000); });

  test('a server started without --replSet returns not-replica-set', async () => {
    sh(['docker', 'rm', '-fv', standalone], 60_000);
    const run = sh(['docker', 'run', '-d', '--name', standalone, '-p', '127.0.0.1:27018:27017', 'mongo:7.0'], 120_000);
    expect(run.code).toBe(0);
    let r = await probe('mongodb://127.0.0.1:27018/habitica?directConnection=true');
    for (let i = 0; i < 30 && !r.ok && r.reason === 'unreachable'; i++) {
      await Bun.sleep(1000);
      r = await probe('mongodb://127.0.0.1:27018/habitica?directConnection=true');
    }
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toBe('not-replica-set');
  }, 120_000);

  test('probe auto-initiates an uninitialized replSet', async () => {
    try {
      const up = sh([devMongo, 'up', '--uninitialized']);
      expect(up.code).toBe(0);
      const r = await probe(TCP_URI);
      expect(r).toEqual({ ok: true, uri: TCP_URI });
      // initiated for real: a second probe needs no initiation and the member is primary
      expect(await probe(SOCKET_URI)).toEqual({ ok: true, uri: SOCKET_URI });
    } finally {
      const restore = sh([devMongo, 'up']);
      if (restore.code !== 0) console.error('restoring dev MongoDB failed:', restore.out);
    }
  }, 300_000);
});
