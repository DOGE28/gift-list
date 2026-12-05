/**
 * Filter items for a viewer based on privacy rules.
 *
 * Rule: purchased items are hidden from the owner of the target individual.
 * All other users and guests see purchased items normally.
 *
 * The rule only ever depends on (purchased, viewerId, individual owner), so the
 * batch helper collapses it to a single ownership lookup per *distinct*
 * individual instead of one query per item.
 */

/**
 * SQLite caps the number of bound parameters in a statement, so a very long id
 * list is issued as several `IN (...)` queries rather than one huge one.
 */
const ID_CHUNK_SIZE = 500;

/**
 * Look up who owns each of the given individuals.
 *
 * Individuals that do not exist simply have no entry in the returned map, which
 * callers must treat as "not yours" -- matching the previous behaviour where a
 * missing row meant the item stayed visible.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {Array<number|null>} individualIds
 * @returns {Map<number, number>} individual id -> owning user id
 */
function ownershipMapForIndividuals(db, individualIds) {
  const owners = new Map();
  for (let i = 0; i < individualIds.length; i += ID_CHUNK_SIZE) {
    const chunk = individualIds.slice(i, i + ID_CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(', ');
    const rows = db
      .prepare(`SELECT id, user_id FROM individuals WHERE id IN (${placeholders})`)
      .all(...chunk);
    for (const row of rows) owners.set(row.id, row.user_id);
  }
  return owners;
}

/**
 * Filter a list of items for a viewer.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {number|null} viewerId - The user id of the viewer (null for guests)
 * @param {object[]} items - Array of item rows
 * @returns {object[]} - Filtered items
 */
export function filterItemsForViewer(db, viewerId, items) {
  if (!Array.isArray(items)) return [];

  // A guest has no identity for the rule to hide anything from, and an
  // unpurchased item is public, so neither case needs a database round-trip.
  if (viewerId == null) return items.slice();

  const candidates = [
    ...new Set(
      items.filter((item) => item.purchased).map((item) => item.individual_id)
    ),
  ];
  if (candidates.length === 0) return items.slice();

  const owners = ownershipMapForIndividuals(db, candidates);
  const hidden = new Set(
    candidates.filter((id) => owners.get(id) === viewerId)
  );
  if (hidden.size === 0) return items.slice();

  return items.filter(
    (item) => !(item.purchased && hidden.has(item.individual_id))
  );
}

/**
 * Filter a single item for a viewer.
 *
 * Kept for callers that already hold one row; it delegates to the batch helper
 * so the privacy rule lives in exactly one place.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {number} viewerId - The user id of the viewer (null for guests)
 * @param {number} individualId - The individual the item is for
 * @param {object} item - The item row
 * @returns {boolean} - true if the item should be visible
 */
export function filterItemForViewer(db, viewerId, individualId, item) {
  if (!item || !item.purchased) return true;
  if (viewerId == null) return true;

  const owners = ownershipMapForIndividuals(db, [individualId]);
  return owners.get(individualId) !== viewerId;
}