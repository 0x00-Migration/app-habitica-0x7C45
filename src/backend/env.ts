// The environment upstream's nconf reads (setupNconf: argv, then env, then a config.json we do not create).
// Values are strings, as environment variables are. Keys come from the nconf.get() calls upstream makes at module
// load in website/transpiled-babel; see the task 6 report for why each one is here.
import { join } from 'node:path';
import type { Secrets } from './state';

// Third-party services this offline build does not use: empty, so upstream's "if configured" checks stay off.
const DISABLED = [
  // e-mail queue (patch 0004 skips mail when unset)
  'WORKER_REDIS_URL', 'WORKER_REDIS_USERNAME', 'WORKER_REDIS_PASSWORD',
  // analytics and logging services
  'AMPLITUDE_KEY', 'AMPLITUDE_SECRET', 'ANALYTICS_DB_URI', 'GA_ID', 'LOGGLY_TOKEN', 'LOGGLY_SUBDOMAIN',
  // Slack
  'SLACK_URL', 'SLACK_FLAGGING_URL', 'SLACK_SUBSCRIPTIONS_URL',
  // social login
  'FACEBOOK_KEY', 'FACEBOOK_SECRET',
  'APPLE_AUTH_CLIENT_ID', 'APPLE_AUTH_KEY_ID', 'APPLE_AUTH_PRIVATE_KEY', 'APPLE_TEAM_ID',
  // push notifications
  'FIREBASE_PROJECT_ID', 'FIREBASE_CLIENT_EMAIL', 'FIREBASE_PRIVATE_KEY',
  // payments and in-app purchases
  'STRIPE_API_KEY', 'STRIPE_PUB_KEY', 'STRIPE_WEBHOOKS_ENDPOINT_SECRET',
  'AMAZON_PAYMENTS_SELLER_ID', 'AMAZON_PAYMENTS_MWS_KEY', 'AMAZON_PAYMENTS_MWS_SECRET', 'AMAZON_PAYMENTS_CLIENT_ID',
  'PAYPAL_CLIENT_ID', 'PAYPAL_CLIENT_SECRET', 'PAYPAL_EXPERIENCE_PROFILE_ID',
  'ITUNES_SHARED_SECRET', 'PLAY_API_ACCESS_TOKEN', 'PLAY_API_REFRESH_TOKEN', 'PLAY_API_CLIENT_ID', 'PLAY_API_CLIENT_SECRET',
  // Redis (rate limiter, disabled below)
  'REDIS_HOST', 'REDIS_PORT', 'REDIS_PASSWORD',
];

export function habiticaEnv(secrets: Secrets, mongoUri: string, dataDir: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of DISABLED) env[key] = '';
  return {
    ...env,
    NODE_ENV: 'production',
    BASE_URL: 'http://acde.local',
    NODE_DB_URI: mongoUri,
    ENABLE_CLUSTER: 'false',
    WEB_CONCURRENCY: '1',
    RATE_LIMITER_ENABLED: 'false',
    MAINTENANCE_MODE: 'false',
    HABITICA_CONTENT_CACHE_PATH: `${join(dataDir, 'content_cache')}/`,
    // The page's origin (http://acde.local) is not the host the request arrives on (a unix socket): no redirects.
    IGNORE_REDIRECT: 'true',
    DISABLE_SSL_ENFORCEMENT: 'true',
    DISABLE_BASE_URL_ENFORCEMENT: 'true',
    // Upstream logs nothing to the console in production otherwise; the runtime's backend log is all we have.
    ENABLE_CONSOLE_LOGS_IN_PROD: 'true',
    // Registration/subscription events in a second "analytics" connection: not needed locally.
    DISABLE_LOCAL_ANALYTICS: 'true',
    PUSH_CONFIGS_APN_ENABLED: 'false',
    SITE_HTTP_AUTH_ENABLED: 'false',
    // paypal-rest-sdk's configure() throws at module load unless the mode is "sandbox" or "live"
    PAYPAL_MODE: 'sandbox',
    AMAZON_PAYMENTS_MODE: 'sandbox',
    // split(',') at module load (libs/challenges/reporting.js); the reports are e-mails, which are off
    FLAG_REPORT_EMAIL: '',
    // passport-google-oauth20 throws at module load (libs/setupPassport.js) without a client id. A placeholder, not a
    // credential: Google sign-in cannot work with it and its button is hidden in the client.
    GOOGLE_CLIENT_ID: 'google-sign-in-disabled',
    GOOGLE_CLIENT_SECRET: 'google-sign-in-disabled',
    ...secrets,
  };
}
