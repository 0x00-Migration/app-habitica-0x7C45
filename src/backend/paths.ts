// Where things are at run time.
//
// The same code runs in two layouts:
//   project:  <project>/src/backend/paths.ts      upstream at <project>/upstream        (two levels up)
//   package:  <package>/backend/src/server.js     upstream at <package>/backend/upstream (one level up; acdev bundles
//             every module into server.js and copies backend.files to the same relative paths under backend/)
// so upstreamRoot() takes the first of the two that holds upstream's package.json.
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The directory of this code (import.meta.url rather than Bun's import.meta.dir: the runtime may also use Node.js).
const here = dirname(fileURLToPath(import.meta.url));

export function upstreamRoot(): string {
  const candidates = [resolve(here, '..', 'upstream'), resolve(here, '..', '..', 'upstream')];
  return candidates.find(dir => existsSync(join(dir, 'package.json'))) ?? candidates[0];
}

// The app's data directory: the runtime sets ACDE_APP_DATA and also makes it the working directory.
export function dataDir(): string {
  return process.env.ACDE_APP_DATA ?? process.cwd();
}
