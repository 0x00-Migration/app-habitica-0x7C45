// State kept in the app's data directory: secrets.json (generated once, 0600) and settings.json (MongoDB URI).
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Secrets {
  SESSION_SECRET: string; // cookie-session signing secret (middlewares/index.js)
  SESSION_SECRET_KEY: string; // AES-256 key, 64 hex chars (libs/encryption.js)
  SESSION_SECRET_IV: string; // 32 hex chars; not read by upstream v5.53.1, kept stable in case a later version does
}

export interface Settings {
  mongoUri?: string;
}

const GENERATORS: Record<keyof Secrets, () => string> = {
  SESSION_SECRET: () => randomBytes(32).toString('hex'),
  SESSION_SECRET_KEY: () => randomBytes(32).toString('hex'),
  SESSION_SECRET_IV: () => randomBytes(16).toString('hex'),
};

const VALID: Record<keyof Secrets, RegExp> = {
  SESSION_SECRET: /^.{32,}$/,
  SESSION_SECRET_KEY: /^[0-9a-f]{64}$/,
  SESSION_SECRET_IV: /^[0-9a-f]{32}$/,
};

function readJson(file: string): { value?: Record<string, unknown>; corrupt: boolean } {
  if (!existsSync(file)) return { corrupt: false };
  try {
    const value = JSON.parse(readFileSync(file, 'utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return { value, corrupt: false };
  } catch {
    // fall through
  }
  return { corrupt: true };
}

// Writes via a temporary file and rename, so a crash never leaves half a file.
function writeJson(file: string, value: unknown, mode: number) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode });
  chmodSync(tmp, mode); // writeFileSync's mode is filtered by the umask
  renameSync(tmp, file);
}

function keepAside(file: string) {
  const aside = `${file}.corrupt-${Date.now()}`;
  renameSync(file, aside);
  console.error(`[habitica] ${file} was unreadable; moved to ${aside}`);
}

// Returns the secrets, generating any that are missing (first start, or a damaged file). Reusing them across starts
// keeps users logged in.
export function loadSecrets(dir: string): Secrets {
  const file = join(dir, 'secrets.json');
  const { value, corrupt } = readJson(file);
  if (corrupt) keepAside(file);
  const stored = value ?? {};
  const secrets = {} as Secrets;
  let changed = !value;
  for (const key of Object.keys(GENERATORS) as (keyof Secrets)[]) {
    const v = stored[key];
    if (typeof v === 'string' && VALID[key].test(v)) {
      secrets[key] = v;
    } else {
      secrets[key] = GENERATORS[key]();
      changed = true;
    }
  }
  if (changed) writeJson(file, secrets, 0o600);
  else chmodSync(file, 0o600);
  return secrets;
}

export function loadSettings(dir: string): Settings {
  const file = join(dir, 'settings.json');
  const { value, corrupt } = readJson(file);
  if (corrupt) keepAside(file);
  const settings: Settings = {};
  if (value && typeof value.mongoUri === 'string' && value.mongoUri.trim()) settings.mongoUri = value.mongoUri.trim();
  return settings;
}

export function saveSettings(dir: string, s: Settings): void {
  writeJson(join(dir, 'settings.json'), s, 0o600);
}
