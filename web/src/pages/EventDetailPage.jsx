import React, { useState, useEffect, useCallback } from 'react';
import { useParams, Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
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
    return <div className="container"><div className="alert alert-error">Event not found</div></div>;
  }

  return (
    <div>
      <div className="header">
        <h1>
          <Link to="/dashboard">←</Link> {event.title}
        </h1>
        <div className="actions">
          <button className="btn btn-secondary" onClick={() => setShowAddItem(true)}>
            + Item
          </button>
          <button className="btn btn-secondary" onClick={() => setShowAddParticipant(true)}>
            + Participant
          </button>
          <button className="btn btn-secondary" onClick={() => setShowGuestTokenModal(true)}>
            Guest Tokens
          </button>
          <button className="btn btn-danger" onClick={logout}>
            Sign Out
          </button>
        </div>
      </div>

      <div className="container">
        {error && <div className="alert alert-error">{error}</div>}
        {notice && <div className="alert alert-success">{notice}</div>}

        <div className="card">
          <h2>{event.title}</h2>
          {event.description && <p>{event.description}</p>}
          <div className="meta">
            {event.event_date || 'No date set'}
            {event.is_active ? ' · Active' : ' · Inactive'}
          </div>
          <div style={{ marginTop: '0.5rem' }}>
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
              onClick={async () => {
                if (!confirm('Delete this event?')) return;
                try {
                  await api.deleteEvent(eventId);
                  window.location.href = '/dashboard';
                } catch (err) {
                  // Surface the failure instead of navigating away and losing it.
                  setError(err.message);
                }
              }}
            >
              Delete Event
            </button>
          </div>
        </div>

        <h3>Participants</h3>
        <div className="grid">
          {participants.map((p) => (
            // Participants from GET /api/events/:id are { individual_id, name }
            // only -- there is no notes field to render here.
            <div key={p.individual_id} className="card">
              <h3>{p.name}</h3>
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
            </div>
          ))}
          {participants.length === 0 && (
            <div className="empty">No participants added yet.</div>
          )}
        </div>

        <h3>Gift Items</h3>
        <ul className="item-list">
          {items.map((item) => (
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
                  {item.purchased && <span className="badge badge-purchased">Purchased</span>}
                  {item.added_by_guest_token && <span className="badge badge-guest">Guest</span>}
                </div>
                <div className="meta">
                  {/* `!= null` rather than truthiness so a $0 price still renders. */}
                  {item.price != null && ` · $${item.price}`}
                  {item.individual_name && ` · For ${item.individual_name}`}
                </div>
              </div>
              <div className="item-actions">
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => handleTogglePurchased(item)}
                >
                  {item.purchased ? 'Unmark' : 'Mark Purchased'}
                </button>
                {item.added_by_user_id === user.id && (
                  <button
                    className="btn btn-danger btn-sm"
                    onClick={() => handleDeleteItem(item.id)}
                  >
                    Delete
                  </button>
                )}
              </div>
            </li>
          ))}
          {items.length === 0 && (
            <div className="empty">No gift items yet.</div>
          )}
        </ul>

        {showAddItem && (
          <div className="card">
            <h3>Add Gift Item</h3>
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
              <div style={{ display: 'flex', gap: '0.5rem' }}>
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
          </div>
        )}

        {showAddParticipant && (
          <div className="card">
            <h3>Add Participant</h3>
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
              <div style={{ display: 'flex', gap: '0.5rem' }}>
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
          </div>
        )}

        {showGuestTokenModal && (
          <div className="card">
            <h3>Guest Tokens</h3>
            {newToken && (
              <div className="alert alert-success">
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
            <div style={{ marginTop: '1rem' }}>
              {guestTokens.map((t) => (
                <div key={t.id} className="item-list" style={{ marginBottom: '0.5rem' }}>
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
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setShowGuestTokenModal(false)}
            >
              Close
            </button>
          </div>
        )}

        {removing && (
          <div
            className="modal-overlay"
            role="dialog"
            aria-modal="true"
            aria-labelledby="remove-participant-title"
          >
            <div className="modal">
              <h3 id="remove-participant-title">Remove {removing.name}?</h3>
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
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default EventDetailPage;
