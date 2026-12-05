import { Router } from 'express';
import crypto from 'node:crypto';
import { handle, httpError, parseId, cleanText, cleanDate, utcSqlTimestamp } from '../util.js';
import { requireAuth } from '../middleware/auth.js';
import { filterItemsForViewer } from '../services/privacy.js';
import { guestTokenTtlDays } from '../config.js';
import db from '../db.js';

const router = Router();

router.use(requireAuth);

/**
 * Load an event, enforcing that the caller owns it.
 * 404 when it does not exist (do not leak existence), 403 when owned by someone else.
 */
function getOwnedEvent(eventId, userId) {
  const event = db.prepare('SELECT * FROM events WHERE id = ?').get(eventId);
  if (!event) throw httpError(404, 'Event not found');
  if (event.user_id !== userId) throw httpError(403, 'Not your event');
  return event;
}

/**
 * Load an event the caller can view (owner, or owns one of its participants).
 *
 * Returns `{ visible: false }` for events that exist but are not the caller's,
 * so the caller can be told 403 rather than 404. The participants payload
 * deliberately omits the individual's owner id -- it is not needed by the UI
 * and would disclose other accounts' ids.
 */
function getVisibleEvent(eventId, viewerId) {
  const event = db.prepare('SELECT * FROM events WHERE id = ?').get(eventId);
  if (!event) throw httpError(404, 'Event not found');

  const ownsParticipant = db
    .prepare(
      `SELECT 1 FROM event_participants ep
       JOIN individuals i ON i.id = ep.individual_id
       WHERE ep.event_id = ? AND i.user_id = ?`
    )
    .get(eventId, viewerId);

  if (event.user_id !== viewerId && !ownsParticipant) {
    return { visible: false };
  }

  return {
    visible: true,
    event,
    participants: db
      .prepare(
        `SELECT ep.individual_id, i.name
         FROM event_participants ep
         JOIN individuals i ON i.id = ep.individual_id
         WHERE ep.event_id = ?`
      )
      .all(eventId),
  };
}

// GET /api/events
// Events the caller owns, plus events they can see because one of the
// participants belongs to them. One query with DISTINCT instead of the
// previous per-event lookup loop.
router.get('/', (req, res) => {
  const events = db
    .prepare(
      `SELECT DISTINCT e.* FROM events e
       LEFT JOIN event_participants ep ON ep.event_id = e.id
       LEFT JOIN individuals i ON i.id = ep.individual_id
       WHERE e.user_id = ? OR i.user_id = ?
       ORDER BY e.created_at DESC`
    )
    .all(req.user.id, req.user.id);

  res.json({ events });
});

// POST /api/events
router.post('/', handle((req, res) => {
  const { title, description, eventDate } = req.body;

  const cleanTitle = cleanText(title, { field: 'title', max: 200, required: true });
  const cleanDescription = cleanText(description, { field: 'description', max: 2000 });
  const cleanEventDate = cleanDate(eventDate, { field: 'eventDate' });

  const result = db
    .prepare('INSERT INTO events (user_id, title, description, event_date, is_active) VALUES (?, ?, ?, ?, 1)')
    .run(req.user.id, cleanTitle, cleanDescription, cleanEventDate);

  const event = db.prepare('SELECT * FROM events WHERE id = ?').get(result.lastInsertRowid);
  res.status(201).json(event);
}));

// GET /api/events/:id
router.get('/:id', (req, res) => {
  const id = parseId(req.params.id, 'eventId');
  const result = getVisibleEvent(id, req.user.id);

  if (!result.visible) {
    throw httpError(403, 'Not authorized to view this event');
  }

  // Join the individual so the UI can label each gift without a second request.
  // The `id DESC` tiebreaker matches /:id/items so both endpoints order
  // same-timestamp items identically.
  const items = db
    .prepare(
      `SELECT it.*, i.name AS individual_name
       FROM items it
       LEFT JOIN individuals i ON i.id = it.individual_id
       WHERE it.event_id = ?
       ORDER BY it.created_at DESC, it.id DESC`
    )
    .all(id);

  const filteredItems = filterItemsForViewer(db, req.user.id, items);

  // Guest tokens are bearer secrets that grant *write* access to the event, so
  // they are disclosed to the owner only -- matching the owner-only
  // /:id/guest-tokens endpoint below. A user who can see this event merely
  // because they own one of its participants must not be able to read them and
  // then mint guest writes for someone else's event.
  const isOwner = result.event.user_id === req.user.id;
  const tokens = isOwner
    ? db
        .prepare('SELECT id, token, created_at, expires_at FROM guest_tokens WHERE event_id = ?')
        .all(id)
    : [];

  res.json({
    event: result.event,
    participants: result.participants,
    items: filteredItems,
    guestTokens: tokens,
  });
});

// GET /api/events/:id/guest-tokens
// Owner only. Admins are deliberately excluded: a guest token grants write
// access to the event, so an admin should not be able to mint tokens for
// events they do not own.
router.get('/:id/guest-tokens', (req, res) => {
  const id = parseId(req.params.id, 'eventId');
  getOwnedEvent(id, req.user.id);

  const tokens = db
    .prepare('SELECT id, token, created_at, expires_at FROM guest_tokens WHERE event_id = ?')
    .all(id);

  res.json({ tokens });
});

// POST /api/events/:id/guest-tokens
router.post('/:id/guest-tokens', handle((req, res) => {
  const eventId = parseId(req.params.id, 'eventId');
  getOwnedEvent(eventId, req.user.id);

  const token = crypto.randomBytes(24).toString('hex');
  const expiresAt = utcSqlTimestamp(new Date(Date.now() + guestTokenTtlDays * 24 * 60 * 60 * 1000));

  db.prepare('INSERT INTO guest_tokens (event_id, token, expires_at) VALUES (?, ?, ?)')
    .run(eventId, token, expiresAt);

  res.status(201).json({ token, url: `/g/${token}`, expires_at: expiresAt });
}));

// PUT /api/events/:id
// Only fields present in the body are changed, and an explicit null/"" clears
// the column -- the previous `description || null` made it impossible to clear
// a description or date.
router.put('/:id', handle((req, res) => {
  const id = parseId(req.params.id, 'eventId');
  const event = getOwnedEvent(id, req.user.id);
  const { title, description, eventDate, is_active } = req.body;

  const nextTitle = title === undefined ? event.title : cleanText(title, { field: 'title', max: 200, required: true });
  const nextDescription = description === undefined ? event.description : cleanText(description, { field: 'description', max: 2000 });
  const nextDate = eventDate === undefined ? event.event_date : cleanDate(eventDate, { field: 'eventDate' });
  const nextActive = is_active === undefined ? event.is_active : (is_active ? 1 : 0);

  db.prepare('UPDATE events SET title = ?, description = ?, event_date = ?, is_active = ? WHERE id = ?').run(
    nextTitle,
    nextDescription,
    nextDate,
    nextActive,
    id
  );

  const updated = db.prepare('SELECT * FROM events WHERE id = ?').get(id);
  res.json(updated);
}));

// DELETE /api/events/:id
// Children are removed before the parent, inside one transaction. The previous
// ordering deleted the event first and hit FK violations, so the request failed
// and left the event half-deleted.
router.delete('/:id', handle((req, res) => {
  const id = parseId(req.params.id, 'eventId');
  getOwnedEvent(id, req.user.id);

  const deleteAll = db.transaction(() => {
    db.prepare('DELETE FROM event_participants WHERE event_id = ?').run(id);
    db.prepare('DELETE FROM items WHERE event_id = ?').run(id);
    db.prepare('DELETE FROM guest_tokens WHERE event_id = ?').run(id);
    db.prepare('DELETE FROM events WHERE id = ?').run(id);
  });
  deleteAll();

  res.json({ ok: true });
}));

// POST /api/events/:id/participants
// The individual must belong to the caller. Without this check any event owner
// could attach another user's individual (an IDOR that leaked names and made
// the victim's gifts visible).
router.post('/:id/participants', handle((req, res) => {
  const eventId = parseId(req.params.id, 'eventId');
  const { individual_id: individualId } = req.body;

  if (individualId === undefined || individualId === null || individualId === '') {
    throw httpError(400, 'individual_id is required');
  }
  const parsedIndividualId = parseId(individualId, 'individual_id');

  getOwnedEvent(eventId, req.user.id);

  const individual = db
    .prepare('SELECT id, user_id, name FROM individuals WHERE id = ?')
    .get(parsedIndividualId);

  if (!individual) {
    throw httpError(404, 'Individual not found');
  }
  if (individual.user_id !== req.user.id) {
    throw httpError(403, 'You can only add your own individuals');
  }

  const existing = db
    .prepare('SELECT 1 FROM event_participants WHERE event_id = ? AND individual_id = ?')
    .get(eventId, parsedIndividualId);
  if (existing) {
    throw httpError(409, 'Individual already participating');
  }

  db.prepare('INSERT INTO event_participants (event_id, individual_id) VALUES (?, ?)')
    .run(eventId, parsedIndividualId);

  res.status(201).json({ ok: true });
}));

// DELETE /api/events/:id/participants/:individualId
// Removing a participant also removes their gift items, in one transaction.
//
// items.individual_id has no ON DELETE clause, so deleting only the
// event_participants row leaves the items behind pointing at someone who is no
// longer on the list. Because both the authed and guest item reads filter on
// event_id alone, those orphans stay visible -- still labelled with the
// removed person's name -- and silently reappear if the person is re-added.
// Cascading keeps `participants` and `items` consistent, which matches the
// event-level DELETE above that already tears down participants, items and
// guest tokens together.
router.delete('/:id/participants/:individualId', handle((req, res) => {
  const eventId = parseId(req.params.id, 'eventId');
  const individualId = parseId(req.params.individualId, 'individualId');

  getOwnedEvent(eventId, req.user.id);

  const existing = db
    .prepare('SELECT 1 FROM event_participants WHERE event_id = ? AND individual_id = ?')
    .get(eventId, individualId);
  if (!existing) {
    throw httpError(404, 'Participant not found');
  }

  // `removedItems` is returned so the caller can tell the user what went with
  // the participant instead of deleting their gifts silently.
  const removedItems = db.transaction(() => {
    const { changes } = db
      .prepare('DELETE FROM items WHERE event_id = ? AND individual_id = ?')
      .run(eventId, individualId);
    db.prepare('DELETE FROM event_participants WHERE event_id = ? AND individual_id = ?')
      .run(eventId, individualId);
    return changes;
  })();

  res.json({ ok: true, removedItems });
}));

// DELETE /api/events/:id/guest-tokens/:tokenId
router.delete('/:id/guest-tokens/:tokenId', handle((req, res) => {
  const eventId = parseId(req.params.id, 'eventId');
  const tokenId = parseId(req.params.tokenId, 'tokenId');

  getOwnedEvent(eventId, req.user.id);

  const gt = db
    .prepare('SELECT id FROM guest_tokens WHERE id = ? AND event_id = ?')
    .get(tokenId, eventId);
  if (!gt) {
    throw httpError(404, 'Guest token not found');
  }

  db.prepare('DELETE FROM guest_tokens WHERE id = ?').run(tokenId);
  res.json({ ok: true });
}));

export default router;