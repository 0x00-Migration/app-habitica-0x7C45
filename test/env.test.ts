import { describe, expect, test } from 'bun:test';
import { habiticaEnv } from '../src/backend/env';

const secrets = { SESSION_SECRET: 's'.repeat(48), SESSION_SECRET_KEY: 'a'.repeat(64), SESSION_SECRET_IV: 'b'.repeat(32) };
const env = habiticaEnv(secrets, 'mongodb://127.0.0.1:27017/habitica?directConnection=true', '/data/app');

describe('habiticaEnv', () => {
  test('habiticaEnv sets BASE_URL to http://acde.local and never includes WORKER_REDIS_URL value', () => {
    expect(env.BASE_URL).toBe('http://acde.local');
    expect(env.WORKER_REDIS_URL ?? '').toBe('');
  });

  test('production mode, database, secrets and content cache', () => {
    expect(env.NODE_ENV).toBe('production');
    expect(env.NODE_DB_URI).toBe('mongodb://127.0.0.1:27017/habitica?directConnection=true');
    expect(env.ENABLE_CLUSTER).toBe('false');
    expect(env.RATE_LIMITER_ENABLED).toBe('false');
    expect(env.HABITICA_CONTENT_CACHE_PATH).toBe('/data/app/content_cache/');
    expect(env.SESSION_SECRET).toBe(secrets.SESSION_SECRET);
    expect(env.SESSION_SECRET_KEY).toBe(secrets.SESSION_SECRET_KEY);
    expect(env.SESSION_SECRET_IV).toBe(secrets.SESSION_SECRET_IV);
  });

  test('no redirects away from the app origin', () => {
    expect(env.IGNORE_REDIRECT).toBe('true');
    expect(env.DISABLE_SSL_ENFORCEMENT).toBe('true');
    expect(env.DISABLE_BASE_URL_ENFORCEMENT).toBe('true');
  });

  test('third-party services are empty', () => {
    for (const k of ['WORKER_REDIS_URL', 'SLACK_URL', 'SLACK_FLAGGING_URL', 'SLACK_SUBSCRIPTIONS_URL', 'LOGGLY_TOKEN',
      'AMPLITUDE_KEY', 'APPLE_AUTH_CLIENT_ID', 'FIREBASE_PROJECT_ID',
      'STRIPE_API_KEY', 'ANALYTICS_DB_URI']) {
      expect(env[k] ?? '').toBe('');
    }
  });

  test('every value is a string', () => {
    for (const v of Object.values(env)) expect(typeof v).toBe('string');
  });
});
