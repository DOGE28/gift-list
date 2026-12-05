/**
 * Create an HTTP error with a status code.
 */
export function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

/**
 * Wrap a route handler so that anything it throws -- synchronously or via a
 * rejected promise -- reaches the Express error middleware exactly once.
 *
 * Both shapes are supported: sync handlers return `undefined`, async ones
 * return a promise. The previous version called `.catch()` unconditionally,
 * which threw a TypeError on every synchronous handler.
 *
 * @param {(req: object, res: object, next: Function) => any} fn
 */
export function handle(fn) {
  return (req, res, next) => {
    let result;
    try {
      result = fn(req, res, next);
    } catch (err) {
      next(err);
      return;
    }
    if (result && typeof result.then === 'function') {
      // Two-argument `then` avoids creating a second unhandled rejection.
      result.then(null, (err) => {
        const e = err instanceof Error ? err : new Error(String(err));
        if (typeof e.status !== 'number') e.status = 500;
        next(e);
      });
    }
  };
}

/**
 * Validate a URL string. Returns true if valid.
 */
export function validateUrl(url) {
  if (!url || typeof url !== 'string') return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Parse a price string to a number, returning null if not valid.
 */
export function toNumber(value) {
  if (value == null) return null;
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : null;
}

/** Longest title we accept for an item. */
export const MAX_TITLE = 500;

/** Largest price we accept, to keep a bad scrape from storing nonsense. */
export const MAX_PRICE = 10000000;

/**
 * Parse an optional price.
 *
 * `0` is a real price, so absence is tested with `== null` / `=== ''` rather
 * than truthiness -- the previous `price || null` silently turned a free
 * item's 0 into NULL.
 */
/** Plain decimal text only -- "1.299,99" or "12abc" are not numbers. */
const DECIMAL_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;

export function cleanPrice(value, field = 'price') {
  if (value === null || value === undefined || value === '') return null;

  let n;
  if (typeof value === 'number') {
    n = value;
  } else if (typeof value === 'string') {
    // `parseFloat("12abc")` is 12, which would quietly store a wrong price for
    // a typo. Require the whole string to be a decimal instead.
    const text = value.trim();
    if (!DECIMAL_RE.test(text)) {
      throw httpError(400, `${field} must be a number`);
    }
    n = Number(text);
  } else {
    throw httpError(400, `${field} must be a number`);
  }

  if (!Number.isFinite(n)) {
    throw httpError(400, `${field} must be a number`);
  }
  if (n < 0) throw httpError(400, `${field} must not be negative`);
  if (n > MAX_PRICE) throw httpError(400, `${field} must be at most ${MAX_PRICE}`);
  return n;
}

/**
 * Validate an optional product URL, returning null when absent or blank.
 *
 * Only the scheme is checked here; resolving the host is the scraper's job
 * (see services/scraper.js), since a stored URL is inert data.
 */
export function cleanUrl(value, field = 'url') {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') {
    throw httpError(400, `${field} must be a URL`);
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!validateUrl(trimmed)) {
    throw httpError(400, `${field} must be a valid http(s) URL`);
  }
  return trimmed;
}

/**
 * Coerce a *scraped* price into a number, or null if it is not one.
 *
 * Scraped prices are third-party text ("$1,299.99", "1.299,99 EUR"), so
 * everything that is not a digit or a dot is stripped and the rest is parsed
 * leniently. Unlike cleanPrice this never throws: an unparseable scraped value
 * must not cost the user their request.
 */
export function parseScrapedPrice(value) {
  if (value === null || value === undefined) return null;
  const digits = String(value).replace(/[^0-9.]/g, '');
  if (!digits || digits === '.') return null;
  const n = Number(digits);
  if (!Number.isFinite(n) || n < 0 || n > MAX_PRICE) return null;
  return n;
}

/**
 * Parse a positive integer route/query parameter.
 *
 * `parseInt` happily returns NaN (and silently truncates "12abc" to 12), so
 * every id coming from the URL is validated here instead. Throws a 400 rather
 * than letting a NaN reach SQL or a comparison.
 *
 * @param {*} value raw value (usually a route param)
 * @param {string} [name] parameter name used in the error message
 * @returns {number} the integer id
 */
export function parseId(value, name = 'id') {
  if (value === null || value === undefined || value === '') {
    throw httpError(400, `${name} is required`);
  }
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0 || String(n) !== String(value).trim()) {
    throw httpError(400, `${name} must be a positive integer`);
  }
  return n;
}

/**
 * Interpret a request-body value as a boolean.
 *
 * Only genuine truthy values count; anything else (including the string
 * "false", "0" and "") is false. This prevents `"false"` from being stored as
 * purchased.
 */
export function toBool(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    return v === 'true' || v === '1' || v === 'yes' || v === 'on';
  }
  return false;
}

/**
 * Trim and length-check a text field from a request body.
 *
 * Callers decide between "leave unchanged" and "clear this field" by checking
 * `body.field !== undefined` *before* calling this; the helper itself always
 * returns either a non-empty string or `null`.
 *
 * @param {*} value raw body value
 * @param {{field?: string, max?: number, required?: boolean}} [opts]
 * @returns {string|null} trimmed text, or null when empty and not required
 */
export function cleanText(value, { field = 'value', max = 2000, required = false } = {}) {
  // null/undefined means "nothing supplied" -- treat as empty, not as a type error.
  if (value === null || value === undefined) {
    if (required) throw httpError(400, `${field} is required`);
    return null;
  }
  if (typeof value !== 'string') {
    throw httpError(400, `${field} must be a string`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    if (required) throw httpError(400, `${field} is required`);
    return null;
  }
  if (trimmed.length > max) {
    throw httpError(400, `${field} must be at most ${max} characters`);
  }
  return trimmed;
}

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Validate a `YYYY-MM-DD` date string, returning null when it is absent/empty.
 *
 * `Date.parse` is NOT sufficient here: it accepts 2026-02-30 and silently rolls
 * it over to 2026-03-02. The components are compared against what the calendar
 * actually produces so out-of-range days/months are rejected.
 */
export function cleanDate(value, { field = 'eventDate' } = {}) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') {
    throw httpError(400, `${field} must be a date string (YYYY-MM-DD)`);
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!DATE_ONLY_RE.test(trimmed)) {
    throw httpError(400, `${field} must be a valid date (YYYY-MM-DD)`);
  }
  const [year, month, day] = trimmed.split('-').map(Number);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw httpError(400, `${field} must be a valid date (YYYY-MM-DD)`);
  }
  return trimmed;
}

/**
 * Format a Date as the SQLite `YYYY-MM-DD HH:MM:SS` UTC string used by the
 * schema's DEFAULT expressions, so generated timestamps compare correctly
 * against `datetime('now')`.
 */
export function utcSqlTimestamp(date = new Date()) {
  return date.toISOString().replace('T', ' ').slice(0, 19);
}
