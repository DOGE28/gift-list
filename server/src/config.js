import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(path.join(__dirname, '..', '..'));

const isProduction = process.env.NODE_ENV === 'production';

export const port = parseInt(process.env.PORT || '8585', 10);

/**
 * JWT signing secret.
 *
 * In production this must be set explicitly; we refuse to start with the
 * development fallback or with a guessable/short secret so that tokens can
 * never be forged with a value that ships in the repo.
 */
function resolveJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    if (isProduction) {
      throw new Error(
        'JWT_SECRET must be set in production. Generate one with: node -e "console.log(crypto.randomBytes(48).toString(\'base64url\'))"'
      );
    }
    console.warn(
      '[config] JWT_SECRET is not set — using an insecure development fallback. Do not do this in production.'
    );
    return 'dev-secret-change-me';
  }
  if (secret.length < 32) {
    if (isProduction) {
      throw new Error('JWT_SECRET must be at least 32 characters long.');
    }
    console.warn('[config] JWT_SECRET is shorter than 32 characters.');
  }
  if (secret === 'dev-secret-change-me') {
    if (isProduction) {
      throw new Error('JWT_SECRET must not be the development fallback value.');
    }
  }
  return secret;
}

export const jwtSecret = resolveJwtSecret();

/** Lifetime of issued JWTs, e.g. "7d". */
export const jwtExpiresIn = process.env.JWT_EXPIRES_IN || '7d';

export const cookieSecure = process.env.COOKIE_SECURE === 'true';

/**
 * Cookie max age in milliseconds, derived from jwtExpiresIn so the cookie
 * never outlives the token it carries (and, more importantly, never expires
 * far earlier than it).
 */
function cookieMaxAgeMs() {
  const raw = jwtExpiresIn;
  const match = /^(\d+)\s*(ms|s|m|h|d|w|y)?$/i.exec(raw.trim());
  if (!match) return 7 * 24 * 60 * 60 * 1000;
  const n = Number(match[1]);
  if (!Number.isFinite(n) || n <= 0) return 7 * 24 * 60 * 60 * 1000;
  const unit = (match[2] || 'd').toLowerCase();
  const multipliers = {
    ms: 1,
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
    w: 7 * 24 * 60 * 60 * 1000,
    y: 365 * 24 * 60 * 60 * 1000,
  };
  return n * multipliers[unit];
}

export const cookieMaxAge = cookieMaxAgeMs();

/** Guest share links expire this many days after creation. */
export const guestTokenTtlDays = Math.max(
  1,
  parseInt(process.env.GUEST_TOKEN_TTL_DAYS || '30', 10) || 30
);

/**
 * Scrape cache TTLs. Successful lookups are kept far longer than failures so
 * a transient upstream error does not poison the cache for a week.
 */
export const scrapeCacheSuccessTtlMs =
  (parseInt(process.env.SCRAPE_SUCCESS_TTL_HOURS || '168', 10) || 168) *
  60 * 60 * 1000;
export const scrapeCacheFailureTtlMs =
  (parseInt(process.env.SCRAPE_FAILURE_TTL_MINUTES || '60', 10) || 60) *
  60 * 1000;

/** Maximum bytes read from a scraped page (2 MiB). */
export const scrapeMaxResponseBytes =
  (parseInt(process.env.SCRAPE_MAX_BYTES || '2097152', 10) || 2097152);

/** Scrape timeout in milliseconds. */
export const scrapeTimeoutMs =
  parseInt(process.env.SCRAPE_TIMEOUT_MS || '15000', 10) || 15000;

/**
 * Set TRUST_PROXY=true when running behind a reverse proxy so that rate
 * limiting sees real client IPs instead of the proxy's.
 */
export const trustProxy = process.env.TRUST_PROXY === 'true';

/**
 * Bootstrap admin account. Only used when the users table is empty:
 *  - if ADMIN_EMAIL and ADMIN_PASSWORD are both set, the account is created
 *    with `must_change_password = 0`;
 *  - otherwise a random password is generated and logged exactly once.
 */
export const adminEmail = process.env.ADMIN_EMAIL || '';
export const adminPassword = process.env.ADMIN_PASSWORD || '';

export const dataDir = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(projectRoot, 'data');
export const dbFile = path.join(dataDir, 'gift-list.db');
export const webDist = process.env.WEB_DIST
  ? path.resolve(process.env.WEB_DIST)
  : (fs.existsSync(path.join(projectRoot, 'public'))
    ? path.join(projectRoot, 'public')
    : path.join(projectRoot, 'web', 'dist'));

/**
 * Random bootstrap admin password (only generated when ADMIN_PASSWORD is unset).
 * Stored lazily so that reading the module never has a side effect.
 */
let bootstrapAdminPassword;
export function getBootstrapAdminPassword() {
  if (!bootstrapAdminPassword) {
    bootstrapAdminPassword = adminPassword ||
      crypto.randomBytes(12).toString('base64url');
  }
  return bootstrapAdminPassword;
}