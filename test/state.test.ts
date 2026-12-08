// loadSecrets / loadSettings / saveSettings: the data-directory state the thin backend keeps ($ACDE_APP_DATA).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, statSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadSecrets, loadSettings, saveSettings } from '../src/backend/state';

function withDir(fn: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'habitica-state-'));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('state', () => {
  test('loadSecrets twice returns identical values', () => {
    withDir(dir => {
      const a = loadSecrets(dir);
      const b = loadSecrets(dir);
      expect(b).toEqual(a);
      expect(a.SESSION_SECRET.length).toBeGreaterThanOrEqual(32);
      expect(a.SESSION_SECRET_KEY).toMatch(/^[0-9a-f]{64}$/);
      expect(a.SESSION_SECRET_IV).toMatch(/^[0-9a-f]{32}$/);
    });
  });

  test('secrets differ between data directories', () => {
    withDir(d1 => withDir(d2 => {
      expect(loadSecrets(d1).SESSION_SECRET_KEY).not.toBe(loadSecrets(d2).SESSION_SECRET_KEY);
    }));
  });

  test('secrets.json is mode 0600', () => {
    withDir(dir => {
      loadSecrets(dir);
      expect(statSync(join(dir, 'secrets.json')).mode & 0o777).toBe(0o600);
    });
  });

  test('a corrupt secrets.json is kept aside and replaced', () => {
    withDir(dir => {
      writeFileSync(join(dir, 'secrets.json'), '{not json');
      const s = loadSecrets(dir);
      expect(s.SESSION_SECRET_KEY).toMatch(/^[0-9a-f]{64}$/);
      expect(readdirSync(dir).some(f => f.startsWith('secrets.json.corrupt-'))).toBe(true);
      expect(loadSecrets(dir)).toEqual(s);
    });
  });

  test('settings round-trip and default to empty', () => {
    withDir(dir => {
      expect(loadSettings(dir)).toEqual({});
      saveSettings(dir, { mongoUri: 'mongodb://h:1/habitica' });
      expect(loadSettings(dir)).toEqual({ mongoUri: 'mongodb://h:1/habitica' });
    });
  });
});
