import { Router } from 'express';
import {
  handle,
  httpError,
  parseId,
  cleanText,
  cleanPrice,
  cleanUrl,
  MAX_TITLE,
} from '../util.js';
import { optionalAuth } from '../middleware/auth.js';
import { filterItemsForViewer } from '../services/privacy.js';
import { applyScrapedMetadata } from '../services/itemMetadata.js';
import db from '../db.js';

const router = Router();

// Guest links are anonymous by design, so nothing here requires auth. The
// middleware is kept so a logged-in visitor is still identified, which is what
// a future owner-aware behaviour would need; no route below reads `req.user`.
router.use(optionalAuth);

/**
 * Columns a guest is allowed to see on an item.
 *
 * Deliberately not `items.*`: that would expose `added_by_user_id` and
 * `added_by_guest_token`, i.e. internal account ids and the tokens other
 * guests contributed with. A guest needs the item, not the attribution.
 */
const GUEST_ITEM_SELECT = `
  SELECT i.id,
         i.event_id,
         i.individual_id,
         i.title,
         i.price,
         i.url,
         i.image_url,
         i.purchased,
         i.created_at,
         ind.name AS individual_name
  FROM items i
  LEFT JOIN individuals ind ON ind.id = i.individual_id
`;

/**
 * Resolve a guest link to the event it points at, or null if it is unusable.
 *
 * Expiry is decided in SQL against the database clock, so there is one
 * definition of "expired" and it does not depend on the host's clock or
 * timezone. A NULL `expires_at` compares false and therefore *fails closed*:
 * the token is rejected. `db.js` backfills a TTL for every pre-existing row on
 * boot, so only a row written by a broken writer could ever be NULL.
 */
function getGuestEvent(token) {
  return db
    .prepare(
      `SELECT e.id,
              e.title,
              e.description,
              e.event_date,
              e.is_active
       FROM guest_tokens gt
       JOIN events e ON e.id = gt.event_id
       WHERE gt.token = ?
         AND gt.expires_at > datetime('now')`
    )
    .get(token);
}

/**
 * Load a guest-visible event, or throw.
 *
 * An unknown link and a dead link both get the same 404, so the response is
 * not an oracle for guessing which tokens are live. A closed event is a
 * different situation -- the link is real, it just no longer accepts
 * submissions -- and is reported as 403.
 */
function requireGuestEvent(token) {
  const event = getGuestEvent(token);
  if (!event) throw httpError(404, 'Invalid or expired guest link');

  if (!event.is_active) {
    throw httpError(403, 'This event is not accepting guest submissions');
  }

  return event;
}

/**
 * Participants as `{id, name}`, so the guest form can offer a picker.
 *
 * Only ids and names: an individual row also carries `user_id` and `notes`,
 * neither of which a guest has any business seeing.
 */
function getParticipants(eventId) {
  return db
    .prepare(
      `SELECT i.id, i.name
       FROM event_participants ep
       JOIN individuals i ON i.id = ep.individual_id
       WHERE ep.event_id = ?
       ORDER BY i.name`
    )
    .all(eventId);
}

// GET /api/g/:token
router.get('/:token', handle((req, res) => {
  const event = requireGuestEvent(req.params.token);

  const items = db
    .prepare(`${GUEST_ITEM_SELECT} WHERE i.event_id = ? ORDER BY i.created_at DESC, i.id DESC`)
    .all(event.id);

  res.json({
    // Built field by field rather than spread from the query result, so the
    // event's owner id and internal flags cannot leak by accident if that
    // query ever grows columns.
    event: {
      id: event.id,
      title: event.title,
      description: event.description,
      event_date: event.event_date,
    },
    participants: getParticipants(event.id),
    // Guests have no identity, so the privacy rule has nothing to hide behind:
    // they see purchased items. That is intentional -- hiding a gift the
    // recipient already received would only cause someone else to buy it too.
    items: filterItemsForViewer(db, null, items),
  });
}));

// POST /api/g/:token/items
router.post('/:token/items', handle(async (req, res) => {
  const event = requireGuestEvent(req.params.token);
  const token = req.params.token;

  const body = req.body ?? {};

  // `individualId` is the older name for this field; `individual_id` is the
  // convention the rest of the API uses. Both are accepted so a stale cached
  // bundle keeps working during a deploy.
  const individualId = parseId(
    body.individual_id ?? body.individualId,
    'individualId'
  );

  // A guest may only add an item *for* someone on the list, never invent a
  // recipient or write to an unrelated event.
  const participant = db
    .prepare('SELECT 1 FROM event_participants WHERE event_id = ? AND individual_id = ?')
    .get(event.id, individualId);
  if (!participant) {
    throw httpError(400, 'Individual is not a participant in this event');
  }

  const title = cleanText(body.title, { field: 'title', max: MAX_TITLE });
  const price = cleanPrice(body.price);
  // Reject an unusable URL rather than silently dropping it, as the old code
  // did by skipping the scrape but still storing whatever it was given.
  const url = cleanUrl(body.url);

  // Fills any blank field from the product page. Never throws: a scrape that
  // fails costs the guest nothing they typed.
  const scraped = await applyScrapedMetadata({ title, price, url });

  // `purchased` is hardcoded to 0 -- a guest has no way to mark anything as
  // already bought, and no reason to try.
  const result = db
    .prepare(
      `INSERT INTO items
         (event_id, individual_id, title, price, url, image_url, purchased, added_by_guest_token)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)`
    )
    .run(
      event.id,
      individualId,
      scraped.title,
      scraped.price,
      url,
      scraped.imageUrl,
      token
    );

  const item = db
    .prepare(`${GUEST_ITEM_SELECT} WHERE i.id = ?`)
    .get(result.lastInsertRowid);

  res.status(201).json(item);
}));

export default router;