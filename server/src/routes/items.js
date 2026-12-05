import { Router } from 'express';
import {
  handle,
  httpError,
  parseId,
  cleanText,
  cleanPrice,
  cleanUrl,
  toBool,
  MAX_TITLE,
} from '../util.js';
import { requireAuth } from '../middleware/auth.js';
import { filterItemsForViewer } from '../services/privacy.js';
import { applyScrapedMetadata } from '../services/itemMetadata.js';
import db from '../db.js';

/**
 * Two routers are exported instead of one, because this module used to be
 * mounted twice in index.js (at /api/events *and* /api/items). Mounting the
 * same router under two prefixes made `GET /api/events/:id` resolve to
 * `GET /api/items/:id` whenever the events router did not handle the path
 * first, so an event id could be interpreted as an item id. Each router now
 * has exactly one home:
 *
 *   eventItemsRouter -> /api/events  (collection endpoints)
 *   itemRouter       -> /api/items   (single-item endpoints)
 */
export const eventItemsRouter = Router();
export const itemRouter = Router();

eventItemsRouter.use(requireAuth);
itemRouter.use(requireAuth);

/** Item rows joined with the individual they belong to. */
const ITEM_SELECT = `
  SELECT i.*, ind.name AS individual_name
  FROM items i
  LEFT JOIN individuals ind ON ind.id = i.individual_id
`;

const GET_ITEM = `${ITEM_SELECT} WHERE i.id = ?`;

/**
 * Load an event the caller may view: the owner, or a user who owns one of the
 * event's participants. Mirrors `getVisibleEvent` in events.js so the two
 * routers disagree about who can see an event in neither case.
 *
 * Distinguishes "does not exist" (404) from "exists but is not yours" (403).
 * The old `checkEventAccess` returned null for both and answered 403, which
 * told an attacker which ids were real only by timing -- and more importantly
 * made a missing event indistinguishable from a forbidden one.
 */
function getAccessibleEvent(eventId, viewerId) {
  const event = db.prepare('SELECT * FROM events WHERE id = ?').get(eventId);
  if (!event) throw httpError(404, 'Event not found');

  if (event.user_id === viewerId) return event;

  const ownsParticipant = db
    .prepare(
      `SELECT 1 FROM event_participants ep
       JOIN individuals i ON i.id = ep.individual_id
       WHERE ep.event_id = ? AND i.user_id = ?`
    )
    .get(eventId, viewerId);

  if (ownsParticipant) return event;

  throw httpError(403, 'Not authorized to view this event');
}

/**
 * Whether the caller may modify or delete an item.
 *
 * Allowed for: the event owner, the owner of the individual the item is for,
 * and -- the case this file was missing -- whoever added the item. Without
 * that last check a contributor could not correct a typo in, or take back,
 * something they had just contributed to a shared list.
 */
function assertCanModifyItem(item, userId) {
  if (item.added_by_user_id === userId) return;

  const event = db
    .prepare('SELECT user_id FROM events WHERE id = ?')
    .get(item.event_id);
  if (event && event.user_id === userId) return;

  const individual = db
    .prepare('SELECT user_id FROM individuals WHERE id = ?')
    .get(item.individual_id);
  if (individual && individual.user_id === userId) return;

  throw httpError(403, 'Not authorized to modify this item');
}

// GET /api/events/:id/items
eventItemsRouter.get('/:id/items', handle((req, res) => {
  const eventId = parseId(req.params.id, 'eventId');
  getAccessibleEvent(eventId, req.user.id);

  const items = db
    .prepare(`${ITEM_SELECT} WHERE i.event_id = ? ORDER BY i.created_at DESC, i.id DESC`)
    .all(eventId);

  res.json({ items: filterItemsForViewer(db, req.user.id, items) });
}));

// POST /api/events/:id/items
eventItemsRouter.post('/:id/items', handle(async (req, res) => {
  const eventId = parseId(req.params.id, 'eventId');
  getAccessibleEvent(eventId, req.user.id);

  const body = req.body ?? {};
  const individualId = parseId(body.individual_id, 'individualId');

  // The individual must already be a participant of this event.
  const participant = db
    .prepare('SELECT 1 FROM event_participants WHERE event_id = ? AND individual_id = ?')
    .get(eventId, individualId);
  if (!participant) {
    throw httpError(400, 'Individual is not a participant in this event');
  }

  const itemTitle = cleanText(body.title, { field: 'title', max: MAX_TITLE });
  const itemPrice = cleanPrice(body.price);
  // Reject rather than silently drop an invalid URL: the old code skipped the
  // scrape for a bad URL but still stored it.
  const itemUrl = cleanUrl(body.url);

  // Fill any blank field from the product page, without ever failing the
  // request because a scrape returned something odd.
  const scraped = await applyScrapedMetadata({
    title: itemTitle,
    price: itemPrice,
    url: itemUrl,
  });

  const result = db
    .prepare(
      `INSERT INTO items (event_id, individual_id, title, price, url, image_url, purchased, added_by_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      eventId,
      individualId,
      scraped.title,
      scraped.price,
      itemUrl,
      scraped.imageUrl,
      toBool(body.purchased) ? 1 : 0,
      req.user.id
    );

  const item = db.prepare(GET_ITEM).get(result.lastInsertRowid);
  res.status(201).json(item);
}));

// GET /api/items/:id
itemRouter.get('/:id', handle((req, res) => {
  const id = parseId(req.params.id, 'itemId');
  const item = db.prepare(GET_ITEM).get(id);
  if (!item) throw httpError(404, 'Item not found');

  getAccessibleEvent(item.event_id, req.user.id);

  // Privacy: hide purchased items from the owner of the target individual.
  const visible = filterItemsForViewer(db, req.user.id, [item])[0];
  if (!visible) throw httpError(404, 'Item not found');

  res.json(visible);
}));

// PUT /api/items/:id
itemRouter.put('/:id', handle((req, res) => {
  const id = parseId(req.params.id, 'itemId');
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
  if (!item) throw httpError(404, 'Item not found');

  assertCanModifyItem(item, req.user.id);

  const body = req.body ?? {};

  // `'field' in body` rather than `body.field !== undefined`: JSON cannot
  // express `undefined`, so a key that is present with a null value means
  // "clear this field", while an absent key means "leave it alone". The old
  // `url ?? item.url` made it impossible to clear a URL at all.
  const title = 'title' in body
    ? cleanText(body.title, { field: 'title', max: MAX_TITLE })
    : item.title;
  const price = 'price' in body ? cleanPrice(body.price) : item.price;
  const url = 'url' in body ? cleanUrl(body.url) : item.url;
  const purchased = 'purchased' in body ? toBool(body.purchased) : item.purchased;

  db.prepare(
    'UPDATE items SET title = ?, price = ?, url = ?, purchased = ? WHERE id = ?'
  ).run(title, price, url, purchased ? 1 : 0, id);

  const updated = db.prepare(GET_ITEM).get(id);
  res.json(updated);
}));

// DELETE /api/items/:id
itemRouter.delete('/:id', handle((req, res) => {
  const id = parseId(req.params.id, 'itemId');
  const item = db.prepare('SELECT * FROM items WHERE id = ?').get(id);
  if (!item) throw httpError(404, 'Item not found');

  assertCanModifyItem(item, req.user.id);

  db.prepare('DELETE FROM items WHERE id = ?').run(id);
  res.json({ ok: true });
}));