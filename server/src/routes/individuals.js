import { Router } from 'express';
import { handle, httpError, parseId, cleanText } from '../util.js';
import { requireAuth } from '../middleware/auth.js';
import db from '../db.js';

const router = Router();

// Longest name/notes we will store. Mirrors the limits enforced below so the
// database is never the thing that rejects a row.
const MAX_NAME_LENGTH = 200;
const MAX_NOTES_LENGTH = 2000;

// All routes require auth. Individuals are per-user; there is no shared access.
router.use(requireAuth);

/**
 * Load an individual and assert the caller owns it.
 *
 * Ownership is checked before any mutation so a caller can never touch another
 * user's row, whether by id or by guessing an autoincrement value.
 */
function getOwnedIndividual(id, userId) {
  const individual = db.prepare('SELECT * FROM individuals WHERE id = ?').get(id);
  if (!individual) {
    throw httpError(404, 'Individual not found');
  }
  if (individual.user_id !== userId) {
    throw httpError(403, 'Not your individual');
  }
  return individual;
}

// GET /api/individuals
router.get('/', handle((req, res) => {
  const individuals = db
    .prepare('SELECT * FROM individuals WHERE user_id = ? ORDER BY created_at DESC')
    .all(req.user.id);
  res.json({ individuals });
}));

// GET /api/individuals/:id
router.get('/:id', handle((req, res) => {
  const id = parseId(req.params.id, 'id');
  res.json({ individual: getOwnedIndividual(id, req.user.id) });
}));

// POST /api/individuals
router.post('/', handle((req, res) => {
  const { name, notes } = req.body || {};

  const cleanName = cleanText(name, {
    field: 'name',
    max: MAX_NAME_LENGTH,
    required: true,
  });
  const cleanNotes = cleanText(notes, { field: 'notes', max: MAX_NOTES_LENGTH });

  const result = db
    .prepare('INSERT INTO individuals (user_id, name, notes) VALUES (?, ?, ?)')
    .run(req.user.id, cleanName, cleanNotes);

  const individual = db
    .prepare('SELECT * FROM individuals WHERE id = ?')
    .get(result.lastInsertRowid);

  res.status(201).json(individual);
}));

/**
 * PUT /api/individuals/:id
 *
 * Partial-update semantics: a field that is absent from the body is left
 * untouched; a field present as null or '' is cleared. This differs from a
 * strict PUT (replace-the-whole-resource), which would mean an omitted `notes`
 * silently wipes the notes. The previous implementation did exactly that -- it
 * kept `name` when omitted but reset `notes` to null -- so the omission was
 * both inconsistent and a data-loss footgun.
 *
 * Ownership cannot be transferred: user_id is never read from the body.
 */
router.put('/:id', handle((req, res) => {
  const id = parseId(req.params.id, 'id');
  const individual = getOwnedIndividual(id, req.user.id);
  const { name, notes } = req.body || {};

  const nextName = name === undefined
    ? individual.name
    : cleanText(name, { field: 'name', max: MAX_NAME_LENGTH, required: true });

  const nextNotes = notes === undefined
    ? individual.notes
    : cleanText(notes, { field: 'notes', max: MAX_NOTES_LENGTH });

  db.prepare('UPDATE individuals SET name = ?, notes = ? WHERE id = ?').run(
    nextName,
    nextNotes,
    id
  );

  const updated = db
    .prepare('SELECT * FROM individuals WHERE id = ?')
    .get(id);
  res.json(updated);
}));

/**
 * DELETE /api/individuals/:id
 *
 * An individual may only be deleted once nothing references it. Both references
 * matter:
 *
 *   - event_participants keeps the individual on one or more events, and
 *   - items.individual_id points at their gift items.
 *
 * The items check is not redundant. Removing someone from an event cascades
  * their items (see routes/events.js), but an individual can still own items
  * for events they are not a participant of, and items added by a guest carry
  * an individual_id without a matching participant row. With no ON DELETE
  * clause on items.individual_id, letting the delete through would surface a
  * raw SQLITE_CONSTRAINT_FOREIGNKEY as a 500.
  */
router.delete('/:id', handle((req, res) => {
  const id = parseId(req.params.id, 'id');
  getOwnedIndividual(id, req.user.id);

  const eventCount = db
    .prepare('SELECT COUNT(*) AS n FROM event_participants WHERE individual_id = ?')
    .get(id).n;
  if (eventCount > 0) {
    throw httpError(400, 'Cannot delete: individual is part of one or more events');
  }

  const itemCount = db
    .prepare('SELECT COUNT(*) AS n FROM items WHERE individual_id = ?')
    .get(id).n;
  if (itemCount > 0) {
    throw httpError(400, 'Cannot delete: individual has gift items');
  }

  db.prepare('DELETE FROM individuals WHERE id = ?').run(id);
  res.json({ ok: true });
}));

export default router;