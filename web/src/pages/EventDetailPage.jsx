import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import ThemeToggle from '../components/ThemeToggle.jsx';
import Modal from '../components/Modal.jsx';
import api from '../api.js';

function EventDetailPage() {
  const { eventId } = useParams();
  const { user, logout } = useAuth();
  const [event, setEvent] = useState(null);
  const [items, setItems] = useState([]);
  const [participants, setParticipants] = useState([]);
  const [individuals, setIndividuals] = useState([]);
  const [guestTokens, setGuestTokens] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAddItem, setShowAddItem] = useState(false);
  const [showAddParticipant, setShowAddParticipant] = useState(false);
  const [showGuestTokenModal, setShowGuestTokenModal] = useState(false);
  const [newItem, setNewItem] = useState({ title: '', url: '', individual_id: '', price: '' });
  const [newParticipant, setNewParticipant] = useState({ individual_id: '' });
  const [newToken, setNewToken] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [submitting, setSubmitting] = useState(false);
  // The participant awaiting confirmation of removal, plus a flag for the
  // in-flight request so the dialog's buttons can be disabled while it runs.
  const [removing, setRemoving] = useState(null);
  const [removingInProgress, setRemovingInProgress] = useState(false);
  // Same confirm-then-act pattern as removal, but Delete Event is a one-off
  // rather than a per-row choice, so the flag is a boolean. The dialog stays
  // unmounted until the button is clicked: nothing is in the DOM (and nothing
  // announced to assistive tech) before then.
  const [showDeleteEvent, setShowDeleteEvent] = useState(false);
  const [deleteInProgress, setDeleteInProgress] = useState(false);

  const load = useCallback(async () => {
    try {
      // GET /api/events/:id already returns the event, its participants, its
      // items (same ordering as GET /:id/items) and, for the event owner only,
      // its guest tokens -- so one round trip is enough.
      const [eventData, individualsData] = await Promise.all([
        api.getEvent(eventId),
        api.getIndividuals(),
      ]);
      setEvent(eventData.event);
      setItems(eventData.items || []);
      setParticipants(eventData.participants || []);
      setGuestTokens(eventData.guestTokens || []);
      setIndividuals(individualsData.individuals || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [eventId]);

  useEffect(() => {
    load();
  }, [load]);

  // GET /api/events/:id returns the full event row, so the ownership check can
  // be done client-side. It is needed because the participant-removal endpoint
  // is owner-only, while this page is also reachable by someone who can merely
  // view the event because one of its participants belongs to them.
  const isOwner = Boolean(event) && event.user_id === user?.id;

  // Group the loaded items under the participant they are assigned to, so each
  // person's gifts sit nested beneath their own row instead of in a flat list
  // that has to repeat "For <name>" on every line to make the owner clear.
  //
  // Both write paths already guarantee the grouping is total: POST
  // /api/events/:id/items and the guest item route each reject an individual
  // who is not a participant of the event, and removing a participant
  // cascades to their items. `unfiled` is the safety net for anything that
  // slips through anyway -- rows written before those guards existed, say.
  // Without it such a gift would simply vanish from the page rather than
  // remain somewhere the user can still see and act on.
  const { groups, unfiled } = useMemo(() => {
    const byParticipant = new Map(participants.map((p) => [p.individual_id, []]));
    const loose = [];
    for (const item of items) {
      const bucket = byParticipant.get(item.individual_id);
      if (bucket) bucket.push(item);
      else loose.push(item);
    }
    return {
      groups: participants.map((p) => ({
        ...p,
        items: byParticipant.get(p.individual_id),
      })),
      unfiled: loose,
    };
  }, [participants, items]);

  // Items for one participant, counted from the already-loaded list so the
  // confirmation dialog can say what is at stake before the request runs.
  function itemsForParticipant(participant) {
    return items.filter((item) => item.individual_id === participant.individual_id);
  }

  // True when the participant is one of the viewer's own individuals. The
  // server's filterItemsForViewer hides *purchased* items belonging to the
  // viewer's own individuals, so for those the client-side count can
  // undercount what the removal will actually delete -- the dialog therefore
  // falls back to unnumbered wording rather than stating a wrong figure.
  function isOwnIndividual(participant) {
    return individuals.some((ind) => ind.id === participant.individual_id);
  }

  // Mirrors the server's assertCanModifyItem, which lets three kinds of user
  // through on PUT/DELETE /api/items/:id: whoever added the item, the owner of
  // the event it belongs to, or the owner of the individual it is assigned to.
  // The client previously only checked the first, so a viewer who could modify
  // an item through the event or the individual was still shown no controls,
  // while a viewer who could do neither was shown controls that 403'd on click.
  // `individuals` comes from GET /api/individuals, which the server already
  // scopes to the caller, so a match here really does mean the viewer owns it.
  function canModifyItem(item) {
    if (item.added_by_user_id === user?.id) return true;
    if (isOwner) return true;
    return isOwnIndividual(item);
  }

  // One gift row, shared by the per-participant disclosures and by the
  // unfiled bucket below so the two can never drift in what they show or in
  // which controls they offer.
  //
  // `showRecipient` is set only for the unfiled bucket, where there is no
  // participant heading to imply who the gift is for; inside a disclosure it
  // would just repeat the name the row is already filed under.
  function renderItem(item, { showRecipient = false } = {}) {
    return (
      <li key={item.id}>
        <div className="item-info">
          <div className="name">
            {item.url ? (
              <a href={item.url} target="_blank" rel="noopener noreferrer">
                {item.title}
              </a>
            ) : (
              item.title
            )}
            {/* Boolean() matters here: `purchased` is an INTEGER column, and a
                bare `0 && <span/>` is falsy *and* renderable, so the raw 0 used
                to paint a stray "0" straight after the title. */}
            {Boolean(item.purchased) && (
              <span className="badge badge-purchased">Purchased</span>
            )}
            {/* TEXT, so null-or-token: cannot hit the trap above. */}
            {item.added_by_guest_token && (
              <span className="badge badge-guest">Guest</span>
            )}
          </div>
          <div className="meta">
            {/* `!= null` rather than truthiness so a $0 price still renders. */}
            {item.price != null && ` · $${item.price}`}
            {showRecipient && item.individual_name && ` · For ${item.individual_name}`}
          </div>
        </div>
        {canModifyItem(item) && (
          <div className="item-actions">
            <button
              className="btn btn-secondary btn-sm"
              onClick={() => handleTogglePurchased(item)}
            >
              {item.purchased ? 'Unmark' : 'Mark Purchased'}
            </button>
            <button
              className="btn btn-danger btn-sm"
              onClick={() => handleDeleteItem(item.id)}
            >
              Delete
            </button>
          </div>
        )}
      </li>
    );
  }

  function removalWarning() {
    if (!removing) return '';
    const count = itemsForParticipant(removing).length;
    if (isOwnIndividual(removing)) {
      return 'Their gift items assigned in this event will be deleted as well.';
    }
    if (count === 0) {
      return 'They have no gift items in this event.';
    }
    return `Their ${count} gift item${count === 1 ? '' : 's'} in this event will be deleted as well.`;
  }

  async function confirmRemoveParticipant() {
    if (!removing || removingInProgress) return;
    setRemovingInProgress(true);
    setError('');
    setNotice('');
    const name = removing.name;
    try {
      // The server deletes the participant and their items in one transaction
      // and reports the number of items that went with them; that count is
      // authoritative, so it is what gets shown once the removal succeeds.
      const data = await api.removeParticipant(eventId, removing.individual_id);
      const removed = data?.removedItems ?? 0;
      setNotice(
        removed > 0
          ? `Removed ${name} and deleted ${removed} gift item${removed === 1 ? '' : 's'}.`
          : `Removed ${name} from the event.`
      );
      setRemoving(null);
      await load();
    } catch (err) {
      setError(err.message);
      setRemoving(null);
    } finally {
      setRemovingInProgress(false);
    }
  }

  async function confirmDeleteEvent() {
    if (deleteInProgress) return;
    setDeleteInProgress(true);
    setError('');
    setNotice('');
    try {
      // DELETE /api/events/:id drops participants, items and guest tokens in
      // one transaction before the event itself, so the cascade is atomic.
      await api.deleteEvent(eventId);
      // Full-page navigation rather than navigate(): the route's data is gone,
      // so a client-side transition would re-render a dead route's state.
      window.location.href = '/dashboard';
    } catch (err) {
      // Surface the failure instead of navigating away and losing it.
      setError(err.message);
    } finally {
      setDeleteInProgress(false);
    }
  }

  async function handleCreateItem(e) {
    e.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      await api.createItem(eventId, newItem);
      setNewItem({ title: '', url: '', individual_id: '', price: '' });
      setShowAddItem(false);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleAddParticipant(e) {
    e.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      await api.addParticipant(eventId, newParticipant);
      setNewParticipant({ individual_id: '' });
      setShowAddParticipant(false);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCreateToken(e) {
    e.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      const data = await api.createGuestToken(eventId);
      setNewToken(data.token);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRevokeToken(tokenId) {
    try {
      await api.revokeGuestToken(eventId, tokenId);
      await load();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleDeleteItem(itemId) {
    try {
      await api.deleteItem(itemId);
      await load();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleTogglePurchased(item) {
    try {
      await api.updateItem(item.id, { purchased: !item.purchased });
      await load();
    } catch (err) {
      setError(err.message);
    }
  }

  if (loading) {
    return <div className="loading">Loading…</div>;
  }

  if (!event) {
    return <div className="container"><div className="alert alert-error" role="alert">Event not found</div></div>;
  }

  return (
    <div>
      <div className="header">
        <h1>
          {/* The arrow glyph has no accessible name of its own, so without this
              label the link announces as "left arrow" instead of "back". */}
          <Link to="/dashboard" aria-label="Back to dashboard">←</Link> {event.title}
        </h1>
        <div className="actions">
          <button className="btn btn-secondary" onClick={() => setShowAddItem(true)}>
            + Item
          </button>
          {/* Both of these drive owner-only endpoints (POST
              /api/events/:id/participants, and the guest-token routes), so a
              participant viewer would only ever be shown a control that 403s.
              "+ Item" is deliberately left ungated: item creation uses
              getAccessibleEvent, so any viewer of the event may add items. */}
          {isOwner && (
            <>
              <button className="btn btn-secondary" onClick={() => setShowAddParticipant(true)}>
                + Participant
              </button>
              <button className="btn btn-secondary" onClick={() => setShowGuestTokenModal(true)}>
                Guest Tokens
              </button>
            </>
          )}
          <button className="btn btn-danger" onClick={logout}>
            Sign Out
          </button>
          <ThemeToggle />
        </div>
      </div>

      <div className="container">
        {/* Errors interrupt (role=alert); confirmations wait their turn
            (role=status) so they never talk over an action in progress. */}
        {error && <div className="alert alert-error" role="alert">{error}</div>}
        {notice && <div className="alert alert-success" role="status">{notice}</div>}

        <div className="card">
          <h2>{event.title}</h2>
          {event.description && <p>{event.description}</p>}
          <div className="meta">
            {event.event_date || 'No date set'}
            {event.is_active ? ' · Active' : ' · Inactive'}
          </div>
          {/* PUT /api/events/:id and DELETE /api/events/:id are both
              owner-only, so the whole block is hidden from viewers. */}
          {isOwner && (
            <div className="mt-2">
              <button
                className="btn btn-secondary btn-sm"
                onClick={async () => {
                  try {
                    await api.updateEvent(eventId, { is_active: !event.is_active });
                    await load();
                  } catch (err) {
                    setError(err.message);
                  }
                }}
              >
                {event.is_active ? 'Deactivate' : 'Activate'}
              </button>
              <button
                className="btn btn-danger btn-sm"
                onClick={() => setShowDeleteEvent(true)}
              >
                Delete Event
              </button>
            </div>
          )}
        </div>

        <h3>Participants</h3>
        {groups.length === 0 ? (
          <div className="empty">No participants added yet.</div>
        ) : (
          <div className="participant-list">
            {groups.map((p) => (
              // A native <details> rather than a button plus aria-expanded: it
              // supplies the keyboard handling, the accessible name and the
              // expanded/collapsed announcement itself, and the open state
              // survives a re-render because the page never had to track it.
              // Participants from GET /api/events/:id are { individual_id,
              // name } only -- there is no notes field to render here.
              <details key={p.individual_id} className="card participant">
                <summary className="participant-summary">
                  <span className="participant-name">{p.name}</span>
                  {/* Counted from the loaded items, so the number always
                      matches what opening the disclosure reveals. That is
                      deliberately not a raw database count:
                      filterItemsForViewer hides purchased items belonging to
                      the viewer's own individuals, so a viewer could otherwise
                      be promised a figure they cannot reconcile with what they
                      can actually see. */}
                  <span className="participant-count">
                    {p.items.length} {p.items.length === 1 ? 'gift' : 'gifts'}
                  </span>
                  <span className="participant-chevron" aria-hidden="true">
                    ▾
                  </span>
                </summary>

                <div className="participant-body">
                  {/* Remove sits inside the panel rather than in the summary:
                      an interactive element nested in <summary> would fight
                      the disclosure's own click-to-toggle, and a destructive
                      action is better off behind an explicit expand anyway. */}
                  {isOwner && (
                    <div className="card-actions">
                      <button
                        className="btn btn-danger btn-sm"
                        onClick={() => {
                          setError('');
                          setNotice('');
                          setRemoving(p);
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  )}
                  {p.items.length === 0 ? (
                    <div className="empty">
                      {p.name} has no gift items in this event.
                    </div>
                  ) : (
                    <ul className="item-list">{p.items.map((item) => renderItem(item))}</ul>
                  )}
                </div>
              </details>
            ))}
          </div>
        )}

        {/* Safety net for items whose individual is not a participant above.
            See the grouping memo: the server rejects those on both write
            paths, so this normally renders nothing at all. If it ever does
            render, the gifts are still listed and still actionable rather than
            silently dropped by the grouping. */}
        {unfiled.length > 0 && (
          <>
            <h3>Other gifts</h3>
            <div className="card">
              {/* A div, not a p: every other .meta in the app is a div/span and
                  there is no global `p { margin: 0 }` reset, so a <p> here
                  would pick up the user-agent's 1em block margins. */}
              <div className="meta">
                These are not attached to anyone listed above.
              </div>
              <ul className="item-list">
                {unfiled.map((item) => renderItem(item, { showRecipient: true }))}
              </ul>
            </div>
          </>
        )}

        {showAddItem && (
          <Modal title="Add Gift Item" onClose={() => setShowAddItem(false)}>
            <form onSubmit={handleCreateItem}>
              <div>
                <label htmlFor="item-title">Title</label>
                <input
                  id="item-title"
                  type="text"
                  value={newItem.title}
                  onChange={(e) => setNewItem({ ...newItem, title: e.target.value })}
                  required
                />
              </div>
              <div>
                <label htmlFor="item-url">Product URL (optional)</label>
                <input
                  id="item-url"
                  type="url"
                  value={newItem.url}
                  onChange={(e) => setNewItem({ ...newItem, url: e.target.value })}
                />
              </div>
              <div>
                <label htmlFor="item-individual">For</label>
                <select
                  id="item-individual"
                  value={newItem.individual_id}
                  onChange={(e) => setNewItem({ ...newItem, individual_id: e.target.value })}
                  required
                >
                  <option value="">Select participant…</option>
                  {participants.map((p) => (
                    <option key={p.individual_id} value={p.individual_id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="item-price">Price (optional)</label>
                <input
                  id="item-price"
                  type="number"
                  min="0"
                  step="0.01"
                  value={newItem.price}
                  onChange={(e) => setNewItem({ ...newItem, price: e.target.value })}
                />
              </div>
              <div className="form-actions">
                <button type="submit" className="btn btn-primary" disabled={submitting}>
                  Add Item
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setShowAddItem(false)}
                >
                  Cancel
                </button>
              </div>
            </form>
          </Modal>
        )}

        {showAddParticipant && (
          <Modal title="Add Participant" onClose={() => setShowAddParticipant(false)}>
            <form onSubmit={handleAddParticipant}>
              <div>
                <label htmlFor="part-individual">Individual</label>
                <select
                  id="part-individual"
                  value={newParticipant.individual_id}
                  onChange={(e) => setNewParticipant({ individual_id: e.target.value })}
                  required
                >
                  <option value="">Select…</option>
                  {individuals.map((ind) => (
                    <option key={ind.id} value={ind.id}>
                      {ind.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="form-actions">
                <button type="submit" className="btn btn-primary" disabled={submitting}>
                  Add
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setShowAddParticipant(false)}
                >
                  Cancel
                </button>
              </div>
            </form>
          </Modal>
        )}

        {showGuestTokenModal && (
          <Modal title="Guest Tokens" onClose={() => setShowGuestTokenModal(false)}>
            {newToken && (
              <div className="alert alert-success" role="status">
                <strong>New token:</strong> {newToken}
                <br />
                Guest link: <code>{window.location.origin}/g/{newToken}</code>
              </div>
            )}
            {/* guest_tokens has no label column, and POST /:id/guest-tokens
                ignores any label sent in the body -- so there is nothing for
                this field to bind to. */}
            <form onSubmit={handleCreateToken}>
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                Generate Token
              </button>
            </form>
            <div className="mt-4">
              {guestTokens.map((t) => (
                <div key={t.id} className="item-list mb-2">
                  <div>
                    {/* Tokens have no label column, so identify them by a token
                        prefix plus their timestamps instead. */}
                    <strong>
                      {t.token.slice(0, 8)}…
                    </strong>
                    <span className="meta"> — created {t.created_at}</span>
                    {t.expires_at && <span className="meta"> · expires {t.expires_at}</span>}
                  </div>
                  <div className="item-actions">
                    <button
                      className="btn btn-danger btn-sm"
                      onClick={() => handleRevokeToken(t.id)}
                    >
                      Revoke
                    </button>
                  </div>
                </div>
              ))}
              {guestTokens.length === 0 && <div className="empty">No guest tokens yet.</div>}
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setShowGuestTokenModal(false)}
              >
                Close
              </button>
            </div>
          </Modal>
        )}

        {removing && (
          <Modal
            title={`Remove ${removing.name}?`}
            onClose={() => {
              if (!removingInProgress) setRemoving(null);
            }}
          >
            <p>{removalWarning()}</p>
            <p>This cannot be undone.</p>
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={removingInProgress}
                onClick={() => setRemoving(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={removingInProgress}
                onClick={confirmRemoveParticipant}
              >
                {removingInProgress ? 'Removing…' : 'Remove'}
              </button>
            </div>
          </Modal>
        )}

        {showDeleteEvent && (
          <Modal
            title="Delete this event?"
            onClose={() => {
              if (!deleteInProgress) setShowDeleteEvent(false);
            }}
          >
            <p>
              This removes <strong>{event.title}</strong> along with its gift
              items, its guest tokens, and the participants attached to it.
              The individuals themselves are kept.
            </p>
            <p>This cannot be undone.</p>
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={deleteInProgress}
                onClick={() => setShowDeleteEvent(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={deleteInProgress}
                onClick={confirmDeleteEvent}
              >
                {deleteInProgress ? 'Deleting…' : 'Delete Event'}
              </button>
            </div>
          </Modal>
        )}
      </div>
    </div>
  );
}

export default EventDetailPage;
