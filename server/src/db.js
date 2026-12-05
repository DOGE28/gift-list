import Database from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs';
import argon2 from 'argon2';
import {
  dataDir,
  dbFile,
  adminEmail,
  guestTokenTtlDays,
  getBootstrapAdminPassword,
} from './config.js';

// Ensure data directory exists
fs.mkdirSync(path.dirname(dbFile), { recursive: true });

const db = new Database(dbFile);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      display_name TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      must_change_password INTEGER NOT NULL DEFAULT 0,
      is_admin INTEGER NOT NULL DEFAULT 0
    );

  CREATE TABLE IF NOT EXISTS individuals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    name TEXT NOT NULL,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    title TEXT NOT NULL,
    description TEXT,
    event_date TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS event_participants (
    event_id INTEGER NOT NULL REFERENCES events(id),
    individual_id INTEGER NOT NULL REFERENCES individuals(id),
    PRIMARY KEY (event_id, individual_id)
  );

  CREATE TABLE IF NOT EXISTS items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id INTEGER NOT NULL REFERENCES events(id),
    individual_id INTEGER NOT NULL REFERENCES individuals(id),
    title TEXT,
    price REAL,
    url TEXT,
    image_url TEXT,
    purchased INTEGER NOT NULL DEFAULT 0,
    added_by_user_id INTEGER,
    added_by_guest_token TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS guest_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id INTEGER NOT NULL REFERENCES events(id),
    token TEXT UNIQUE NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT
  );

  CREATE TABLE IF NOT EXISTS scrape_cache (
    url TEXT PRIMARY KEY,
    title TEXT,
    price TEXT,
    image_url TEXT,
    scraped_at TEXT NOT NULL DEFAULT (datetime('now')),
    success INTEGER NOT NULL DEFAULT 1
  );
`);

/**
 * Add a column if the running database predates it. Additive only — existing
 * rows keep their values, and the column carries a default so SQLite accepts
 * the ALTER on a populated table.
 */
function ensureColumn(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!columns.includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

// --- Migrations for databases created before these columns existed -----------
ensureColumn('users', 'must_change_password', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('users', 'is_admin', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('events', 'is_active', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('guest_tokens', 'expires_at', 'TEXT');
ensureColumn('scrape_cache', 'success', 'INTEGER NOT NULL DEFAULT 1');

// Rows written before `success` existed that hold no metadata are failures.
db.prepare(`
  UPDATE scrape_cache
     SET success = 0
   WHERE title IS NULL AND price IS NULL AND image_url IS NULL
`).run();

// Pre-existing guest links get a fresh window rather than being locked out.
db.prepare(`
  UPDATE guest_tokens
     SET expires_at = datetime('now', ?)
   WHERE expires_at IS NULL
`).run(`+${guestTokenTtlDays} days`);

/** Plain decimal text only -- "1.299,99" or "$12" are not numbers. */
const DECIMAL_RE = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function toRealOrNull(value) {
  if (value == null) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = String(value).trim();
  if (!DECIMAL_RE.test(text)) return null;
  const parsed = Number(text);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * `items.price` used to be declared TEXT, and SQLite's TEXT affinity coerced
 * every numeric price back to a string on write: binding 120.5 stored "120.5"
 * and binding 0 stored "0.0". Rows written before that held raw scraped text
 * ("379", "19.99"), so the column ended up mixing storage classes and could not
 * be sorted or compared numerically.
 *
 * SQLite cannot change a column's type in place, so this rebuilds the table the
 * documented way -- copy into a correctly typed table, drop the old one, rename
 * it back. Values that are not a plain decimal become NULL rather than a bogus
 * 0. The index block further down recreates the indexes that DROP TABLE takes
 * with it.
 */
function migrateItemsPriceToReal() {
  const priceColumn = db
    .prepare('PRAGMA table_info(items)')
    .all()
    .find((column) => column.name === 'price');

  if (!priceColumn || priceColumn.type.toUpperCase() === 'REAL') return;

  // foreign_keys is a no-op inside a transaction, so it has to be toggled out here.
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE items_rebuilt (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          event_id INTEGER NOT NULL REFERENCES events(id),
          individual_id INTEGER NOT NULL REFERENCES individuals(id),
          title TEXT,
          price REAL,
          url TEXT,
          image_url TEXT,
          purchased INTEGER NOT NULL DEFAULT 0,
          added_by_user_id INTEGER,
          added_by_guest_token TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        )
      `);

      const insert = db.prepare(`
        INSERT INTO items_rebuilt
          (id, event_id, individual_id, title, price, url, image_url,
           purchased, added_by_user_id, added_by_guest_token, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const rows = db
        .prepare(`
          SELECT id, event_id, individual_id, title, price, url, image_url,
                 purchased, added_by_user_id, added_by_guest_token, created_at
            FROM items
        `)
        .all();

      for (const row of rows) {
        insert.run(
          row.id,
          row.event_id,
          row.individual_id,
          row.title,
          toRealOrNull(row.price),
          row.url,
          row.image_url,
          row.purchased,
          row.added_by_user_id,
          row.added_by_guest_token,
          row.created_at
        );
      }

      db.exec('DROP TABLE items');
      db.exec('ALTER TABLE items_rebuilt RENAME TO items');

      const violations = db.prepare('PRAGMA foreign_key_check').all();
      if (violations.length > 0) {
        throw new Error(
          `items.price rebuild failed foreign key check: ${JSON.stringify(violations.slice(0, 5))}`
        );
      }

      console.log(`[db] Migrated items.price from TEXT to REAL (${rows.length} rows).`);
    })();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

migrateItemsPriceToReal();

// --- Indexes -----------------------------------------------------------------
// Foreign keys in SQLite are not automatically indexed, which turned every
// lookup/join below into a full table scan.
db.exec(`
  CREATE INDEX IF NOT EXISTS idx_individuals_user_id ON individuals(user_id);
  CREATE INDEX IF NOT EXISTS idx_events_user_id ON events(user_id);
  CREATE INDEX IF NOT EXISTS idx_event_participants_individual_id
    ON event_participants(individual_id);
  CREATE INDEX IF NOT EXISTS idx_items_event_id ON items(event_id);
  CREATE INDEX IF NOT EXISTS idx_items_individual_id ON items(individual_id);
  CREATE INDEX IF NOT EXISTS idx_items_added_by_user_id
    ON items(added_by_user_id);
  CREATE INDEX IF NOT EXISTS idx_guest_tokens_event_id ON guest_tokens(event_id);
`);

/**
 * Bootstrap an admin account — but only on a genuinely empty database.
 *
 * The old behaviour inserted `admin@changeme.com` / `admin123` on every boot,
 * which meant a fresh deployment always had a publicly known admin account.
 * Now: if ADMIN_EMAIL/ADMIN_PASSWORD are configured the account is created
 * ready to use; otherwise a random password is generated, logged once, and
 * the account is required to change it at first login.
 */
const userCount = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
if (userCount === 0) {
  const email = (adminEmail || 'admin@example.com').toLowerCase().trim();
  const password = getBootstrapAdminPassword();
  const adminHash = await argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 4,
  });

  db.prepare(
    `INSERT INTO users (email, password_hash, display_name, must_change_password, is_admin)
     VALUES (?, ?, ?, ?, 1)`
  ).run(email, adminHash, 'Admin', adminEmail ? 0 : 1);

  if (adminEmail) {
    console.log(`[db] Created bootstrap admin account for ${email}.`);
  } else {
    console.log(
      `[db] No users found — created bootstrap admin account ${email}.\n` +
      `[db] One-time password (change it at first login): ${password}\n`
    );
  }
}

export default db;