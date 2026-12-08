import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dataDir, upstreamRoot } from '../src/backend/paths';

describe('paths', () => {
  test('upstreamRoot finds the upstream submodule in the project layout', () => {
    expect(upstreamRoot()).toBe(resolve(import.meta.dir, '..', 'upstream'));
    expect(existsSync(join(upstreamRoot(), 'website/transpiled-babel/server.js'))).toBe(true);
    expect(existsSync(join(upstreamRoot(), 'website/transpiled-babel/libs/setupNconf.js'))).toBe(true);
  });

  test('dataDir is ACDE_APP_DATA, else the working directory', () => {
    const saved = process.env.ACDE_APP_DATA;
    try {
      process.env.ACDE_APP_DATA = '/some/where';
      expect(dataDir()).toBe('/some/where');
      delete process.env.ACDE_APP_DATA;
      expect(dataDir()).toBe(process.cwd());
    } finally {
      if (saved === undefined) delete process.env.ACDE_APP_DATA;
      else process.env.ACDE_APP_DATA = saved;
    }
  });
});
