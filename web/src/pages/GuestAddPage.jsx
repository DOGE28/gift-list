import React, { useState, useEffect, useCallback } from 'react';
import { useParams } from 'react-router-dom';
import ThemeToggle from '../components/ThemeToggle.jsx';
import api from '../api.js';

function GuestAddPage() {
  const { token } = useParams();
  const [event, setEvent] = useState(null);
  const [participants, setParticipants] = useState([]);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [newItem, setNewItem] = useState({ individual_id: '', title: '', url: '', price: '' });
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await api.guestGetItems(token);
      setEvent(data.event);
      setParticipants(data.participants || []);
      setItems(data.items || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleSubmit(e) {
    e.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      const payload = {
        individual_id: parseInt(newItem.individual_id, 10),
        title: newItem.title,
        url: newItem.url || undefined,
        price: newItem.price ? parseFloat(newItem.price) : undefined,
      };
      await api.guestCreateItem(token, payload);
      setNewItem({ individual_id: '', title: '', url: '', price: '' });
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return <div className="loading">Loading…</div>;
  }

  if (error && !event) {
    return (
      <div className="container">
        <div className="alert alert-error" role="alert">{error}</div>
      </div>
    );
  }

  return (
    <div>
      <div className="header">
        <div className="header-title">
          <h1>{event?.title || 'Guest Gift List'}</h1>
          {event?.event_date && <p>{event.event_date}</p>}
        </div>
        <div className="actions">
          <ThemeToggle />
        </div>
      </div>
      <div className="container">
        {error && <div className="alert alert-error" role="alert">{error}</div>}

        <h3>Current Gifts</h3>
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
                  {/* Boolean() for the same reason as the price guard below:
                      `purchased` is an INTEGER column, so a bare `0 && <span/>`
                      renders a stray "0" after the title. */}
                  {Boolean(item.purchased) && (
                    <span className="badge badge-purchased">Purchased</span>
                  )}
                </div>
                <div className="meta">
                  {item.individual_name && <span>for {item.individual_name}</span>}
                  {/* `!= null` rather than truthiness: cleanPrice() stores null for
                      "no price" but a real 0, and `{0 && ...}` would render a
                      bare "0". Matches EventDetailPage. */}
                  {item.price != null && ` · $${item.price}`}
                </div>
              </div>
            </li>
          ))}
          {items.length === 0 && <div className="empty">No gifts added yet.</div>}
        </ul>

        <h3>Add a Gift</h3>
        <div className="card">
          <form onSubmit={handleSubmit}>
            <div>
              <label htmlFor="guest-item-individual">Gift For</label>
              <select
                id="guest-item-individual"
                value={newItem.individual_id}
                onChange={(e) => setNewItem({ ...newItem, individual_id: e.target.value })}
                required
              >
                <option value="">Select a person…</option>
                {participants.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="guest-item-title">Gift Title</label>
              <input
                id="guest-item-title"
                type="text"
                value={newItem.title}
                onChange={(e) => setNewItem({ ...newItem, title: e.target.value })}
                required
              />
            </div>
            <div>
              <label htmlFor="guest-item-url">Product URL (optional)</label>
              <input
                id="guest-item-url"
                type="url"
                value={newItem.url}
                onChange={(e) => setNewItem({ ...newItem, url: e.target.value })}
              />
            </div>
            <div>
              <label htmlFor="guest-item-price">Price (optional)</label>
              <input
                id="guest-item-price"
                type="number"
                step="0.01"
                min="0"
                value={newItem.price}
                onChange={(e) => setNewItem({ ...newItem, price: e.target.value })}
              />
            </div>
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting ? 'Adding…' : 'Add Gift'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}

export default GuestAddPage;
