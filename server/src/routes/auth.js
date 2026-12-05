import { Router } from 'express';
import argon2 from 'argon2';
import jwt from 'jsonwebtoken';
import { handle, httpError } from '../util.js';
import { requireAuth } from '../middleware/auth.js';
import db from '../db.js';
import {
  jwtSecret,
  jwtExpiresIn,
  cookieSecure,
  cookieMaxAge,
} from '../config.js';

const router = Router();

const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 65536,
  timeCost: 3,
  parallelism: 4,
};

function signToken(userId) {
  return jwt.sign({ sub: String(userId) }, jwtSecret, { expiresIn: jwtExpiresIn });
}

/** Cookie options shared by set and clear so the browser actually drops it. */
const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: cookieSecure,
  sameSite: 'Strict',
  maxAge: cookieMaxAge,
};

function setAuthCookie(res, token) {
  res.cookie('token', token, COOKIE_OPTIONS);
}

function validatePassword(password) {
  if (typeof password !== 'string' || password.length === 0) {
    return 'Password is required';
  }
  if (password.length > 200) {
    return 'Password must be at most 200 characters';
  }
  if (password.length < 8) return 'Password must be at least 8 characters';
  if (!/[0-9]/.test(password)) return 'Password must contain at least one number';
  if (!/[A-Z]/.test(password)) return 'Password must contain at least one capital letter';
  if (!/[^a-zA-Z0-9 ]/.test(password)) return 'Password must contain at least one special character';
  return null;
}

/**
 * Normalize an email for storage, or throw a 400 if it is unusable.
 * Callers only ever want one of those two outcomes, so this does not return an
 * "email or error" union.
 */
function normalizeEmail(email) {
  if (typeof email !== 'string' || email.trim().length === 0) {
    throw httpError(400, 'Email is required');
  }
  const normalized = email.toLowerCase().trim();
  if (normalized.length < 3 || normalized.length > 254) {
    throw httpError(400, 'Invalid email');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    throw httpError(400, 'Invalid email');
  }
  return normalized;
}

function userResponse(user) {
  return {
    user: {
      id: user.id,
      email: user.email,
      displayName: user.displayName ?? user.display_name,
      mustChangePassword: Boolean(user.mustChangePassword ?? user.must_change_password),
      isAdmin: Boolean(user.isAdmin ?? user.is_admin),
    },
  };
}

// POST /api/auth/register
router.post(
  '/register',
  handle(async (req, res) => {
    const { email, password, displayName } = req.body ?? {};

    if (!email || !password || !displayName) {
      throw httpError(400, 'email, password, and displayName are required');
    }

    const normalizedEmail = normalizeEmail(email);

    const passwordError = validatePassword(password);
    if (passwordError) {
      throw httpError(400, passwordError);
    }
    if (typeof displayName !== 'string' || displayName.trim().length === 0) {
      throw httpError(400, 'Display name is required');
    }
    if (displayName.trim().length > 100) {
      throw httpError(400, 'Display name too long');
    }

    // Check for existing user
    const existing = db
      .prepare('SELECT id FROM users WHERE email = ?')
      .get(normalizedEmail);
    if (existing) {
      throw httpError(409, 'Email already in use');
    }

    const hash = await argon2.hash(password, ARGON2_OPTIONS);

    const result = db
      .prepare('INSERT INTO users (email, password_hash, display_name) VALUES (?, ?, ?)')
      .run(normalizedEmail, hash, displayName.trim());

    const userId = Number(result.lastInsertRowid);
    const token = signToken(userId);
    setAuthCookie(res, token);

    const user = db
      .prepare('SELECT id, email, display_name, must_change_password, is_admin FROM users WHERE id = ?')
      .get(userId);
    res.status(201).json(userResponse(user));
  })
);

// POST /api/auth/login
router.post(
  '/login',
  handle(async (req, res) => {
    const { email, password } = req.body ?? {};
    if (typeof email !== 'string' || typeof password !== 'string' || !email || !password) {
      throw httpError(400, 'email and password are required');
    }

    const user = db
      .prepare('SELECT id, email, display_name, password_hash, must_change_password, is_admin FROM users WHERE email = ?')
      .get(email.toLowerCase().trim());

    if (!user) {
      throw httpError(401, 'Invalid email or password');
    }

    const valid = await argon2.verify(user.password_hash, password);
    if (!valid) {
      throw httpError(401, 'Invalid email or password');
    }

    const token = signToken(user.id);
    setAuthCookie(res, token);

    res.json(userResponse(user));
  })
);

// POST /api/auth/logout
router.post('/logout', (req, res) => {
  res.clearCookie('token', COOKIE_OPTIONS);
  res.json({ ok: true });
});

// GET /api/auth/me
router.get('/me', requireAuth, (req, res) => {
  // req.user is loaded fresh on every request by requireAuth.
  res.json(userResponse(req.user));
});

// POST /api/auth/change-credentials
router.post(
  '/change-credentials',
  requireAuth,
  handle(async (req, res) => {
    const { currentPassword, email, password } = req.body ?? {};

    if (!email || !password) {
      throw httpError(400, 'email and password are required');
    }
    if (typeof currentPassword !== 'string' || !currentPassword) {
      throw httpError(400, 'Current password is required');
    }

    const normalizedEmail = normalizeEmail(email);

    const passwordError = validatePassword(password);
    if (passwordError) {
      throw httpError(400, passwordError);
    }

    // Confirm the caller actually holds the current credential. Without this a
    // stolen-but-unexpired session could silently take over the account.
    const current = db
      .prepare('SELECT id, password_hash FROM users WHERE id = ?')
      .get(req.user.id);
    if (!current) {
      throw httpError(401, 'Account no longer exists');
    }
    const currentValid = await argon2.verify(current.password_hash, currentPassword);
    if (!currentValid) {
      throw httpError(401, 'Current password is incorrect');
    }

    // Check if the new email is already taken by another user
    const existing = db
      .prepare('SELECT id FROM users WHERE email = ? AND id != ?')
      .get(normalizedEmail, req.user.id);
    if (existing) {
      throw httpError(409, 'Email already in use');
    }

    const hash = await argon2.hash(password, ARGON2_OPTIONS);

    db.prepare(
      'UPDATE users SET email = ?, password_hash = ?, must_change_password = 0 WHERE id = ?'
    ).run(normalizedEmail, hash, req.user.id);

    const user = db
      .prepare('SELECT id, email, display_name, must_change_password, is_admin FROM users WHERE id = ?')
      .get(req.user.id);

    const token = signToken(user.id);
    setAuthCookie(res, token);

    res.json(userResponse(user));
  })
);

/**
 * DELETE /api/auth/account
 *
 * Permanently deletes the caller's account and everything they own. Requires
 * the current password so a stolen session cannot wipe an account.
 *
 * Deletion order respects the foreign keys (which are ON):
 *   1. items, guest tokens and participants of the user's own events
 *   2. the user's events
 *   3. items that reference the user's individuals — these live in *other*
 *      people's events, and items.individual_id is NOT NULL, so they cannot be
 *      reassigned and have to go
 *   4. the user's individuals (and their event_participant rows)
 *   5. attribution on items the user added elsewhere — set to NULL rather than
 *      deleting, so other users keep their gift lists
 *   6. the user row itself
 */
router.delete(
  '/account',
  requireAuth,
  handle(async (req, res) => {
    const { password } = req.body ?? {};
    if (typeof password !== 'string' || !password) {
      throw httpError(400, 'Password is required to delete your account');
    }

    const user = db
      .prepare('SELECT id, password_hash FROM users WHERE id = ?')
      .get(req.user.id);
    if (!user) {
      throw httpError(401, 'Account no longer exists');
    }
    const valid = await argon2.verify(user.password_hash, password);
    if (!valid) {
      throw httpError(401, 'Password is incorrect');
    }

    const userId = req.user.id;

    const deleteAccount = db.transaction(() => {
      const eventIds = db
        .prepare('SELECT id FROM events WHERE user_id = ?')
        .all(userId)
        .map((r) => r.id);

      if (eventIds.length > 0) {
        const placeholders = eventIds.map(() => '?').join(',');
        db.prepare(`DELETE FROM items WHERE event_id IN (${placeholders})`).run(...eventIds);
        db.prepare(`DELETE FROM guest_tokens WHERE event_id IN (${placeholders})`).run(...eventIds);
        db.prepare(`DELETE FROM event_participants WHERE event_id IN (${placeholders})`).run(...eventIds);
        db.prepare(`DELETE FROM events WHERE id IN (${placeholders})`).run(...eventIds);
      }

      const individualIds = db
        .prepare('SELECT id FROM individuals WHERE user_id = ?')
        .all(userId)
        .map((r) => r.id);

      if (individualIds.length > 0) {
        const placeholders = individualIds.map(() => '?').join(',');
        // Items in other users' events may point at these individuals; the
        // column is NOT NULL so they cannot be moved, only removed.
        db.prepare(`DELETE FROM items WHERE individual_id IN (${placeholders})`).run(...individualIds);
        db.prepare(`DELETE FROM event_participants WHERE individual_id IN (${placeholders})`).run(...individualIds);
        db.prepare(`DELETE FROM individuals WHERE id IN (${placeholders})`).run(...individualIds);
      }

      // Keep the gifts, drop the attribution.
      db.prepare('UPDATE items SET added_by_user_id = NULL WHERE added_by_user_id = ?').run(userId);

      db.prepare('DELETE FROM users WHERE id = ?').run(userId);
    });

    deleteAccount();

    res.clearCookie('token', COOKIE_OPTIONS);
    res.json({ ok: true });
  })
);

export default router;