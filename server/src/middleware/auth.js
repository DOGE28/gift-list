import jwt from 'jsonwebtoken';
import { jwtSecret } from '../config.js';
import { httpError } from '../util.js';
import db from '../db.js';

/**
 * Columns needed to authorize a request. Kept explicit so a password hash can
 * never ride along on `req.user`.
 */
const USER_COLUMNS = 'id, email, display_name, is_admin, must_change_password';

/**
 * Load the user behind a verified token.
 *
 * Tokens are only trusted for identity; the account is re-read on every
 * request so that a deleted, demoted, or password-reset user loses access
 * immediately instead of keeping whatever privileges the token was signed
 * with. Returns null when the account no longer exists.
 */
function loadUser(id) {
  if (!Number.isInteger(id) || id <= 0) return null;
  const row = db
    .prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`)
    .get(id);
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    isAdmin: Boolean(row.is_admin),
    mustChangePassword: Boolean(row.must_change_password),
  };
}

/**
 * Verify a JWT and return the user id, or null if the token is unusable.
 */
function verifyToken(token) {
  try {
    const decoded = jwt.verify(token, jwtSecret);
    const id = Number(decoded.sub);
    return Number.isInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}

/**
 * Middleware that requires a valid JWT cookie.
 * Attaches `req.user` with the current user record (id, email, displayName,
 * isAdmin, mustChangePassword).
 */
export function requireAuth(req, res, next) {
  const token = req.cookies?.token;
  if (!token) {
    return next(httpError(401, 'Not authenticated'));
  }

  const id = verifyToken(token);
  if (!id) {
    return next(httpError(401, 'Invalid or expired token'));
  }

  const user = loadUser(id);
  if (!user) {
    return next(httpError(401, 'Account no longer exists'));
  }

  req.user = user;
  next();
}

/**
 * Middleware that optionally attaches `req.user` if a valid token is present.
 * Never rejects — anonymous access is expected on public routes.
 */
export function optionalAuth(req, res, next) {
  const token = req.cookies?.token;
  if (token) {
    const id = verifyToken(token);
    if (id) {
      const user = loadUser(id);
      if (user) req.user = user;
    }
  }
  next();
}

/**
 * Middleware that requires an admin account. Use after `requireAuth`.
 */
export function requireAdmin(req, res, next) {
  if (!req.user?.isAdmin) {
    return next(httpError(403, 'Admin access required'));
  }
  next();
}