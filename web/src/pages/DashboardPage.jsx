import React, { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import ThemeToggle from '../components/ThemeToggle.jsx';
import Modal from '../components/Modal.jsx';
import api from '../api.js';

function DashboardPage() {
  const { user, logout } = useAuth();
  const [events, setEvents] = useState([]);
  const [individuals, setIndividuals] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showEventModal, setShowEventModal] = useState(false);
  const [showIndividualModal, setShowIndividualModal] = useState(false);
  const [newEvent, setNewEvent] = useState({ title: '', description: '', eventDate: '' });
  const [newIndividual, setNewIndividual] = useState({ name: '', notes: '' });
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const load = useCallback(async () => {
    try {
      const [eventsData, individualsData] = await Promise.all([
        api.getEvents(),
        api.getIndividuals(),
      ]);
      setEvents(eventsData.events || []);
      setIndividuals(individualsData.individuals || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function handleCreateEvent(e) {
    e.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      const data = await api.createEvent(newEvent);
      setNewEvent({ title: '', description: '', eventDate: '' });
      setShowEventModal(false);
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCreateIndividual(e) {
    e.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      const data = await api.createIndividual(newIndividual);
      setNewIndividual({ name: '', notes: '' });
      setShowIndividualModal(false);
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

  return (
    <div>
      <div className="header">
        <h1>Gift List</h1>
        <div className="actions">
          <button className="btn btn-secondary" onClick={() => setShowEventModal(true)}>
            + Event
          </button>
          <button className="btn btn-secondary" onClick={() => setShowIndividualModal(true)}>
            + Individual
          </button>
          <button className="btn btn-danger" onClick={logout}>
            Sign Out
          </button>
          <ThemeToggle />
        </div>
      </div>

      <div className="container">
        {error && <div className="alert alert-error" role="alert">{error}</div>}

        <h2>My Events</h2>
        <div className="grid">
          {events.map((event) => (
            <div key={event.id} className="card">
              <h3>
                <Link to={`/events/${event.id}`}>{event.title}</Link>
              </h3>
              {event.description && <p>{event.description}</p>}
              <div className="meta">
                {event.event_date || 'No date set'}
                {event.is_active ? ' · Active' : ' · Inactive'}
              </div>
            </div>
          ))}
          {events.length === 0 && (
            <div className="empty">No events yet. Create your first event.</div>
          )}
        </div>

        <h2>Individuals</h2>
        <div className="grid">
          {individuals.map((ind) => (
            <div key={ind.id} className="card">
              <h3>{ind.name}</h3>
              {ind.notes && <p>{ind.notes}</p>}
              <div className="meta">
                Owner: {ind.user_id === user?.id ? 'You' : 'Other'}
              </div>
            </div>
          ))}
          {individuals.length === 0 && (
            <div className="empty">No individuals yet. Add someone.</div>
          )}
        </div>

        {showEventModal && (
          <Modal title="Create Event" onClose={() => setShowEventModal(false)}>
            <form onSubmit={handleCreateEvent}>
              <div>
                <label htmlFor="event-title">Title</label>
                <input
                  id="event-title"
                  type="text"
                  value={newEvent.title}
                  onChange={(e) => setNewEvent({ ...newEvent, title: e.target.value })}
                  required
                />
              </div>
              <div>
                <label htmlFor="event-desc">Description</label>
                <input
                  id="event-desc"
                  type="text"
                  value={newEvent.description}
                  onChange={(e) => setNewEvent({ ...newEvent, description: e.target.value })}
                />
              </div>
              <div>
                <label htmlFor="event-date">Event Date</label>
                <input
                  id="event-date"
                  type="date"
                  value={newEvent.eventDate}
                  onChange={(e) => setNewEvent({ ...newEvent, eventDate: e.target.value })}
                  required
                />
              </div>
              <div className="form-actions">
                <button type="submit" className="btn btn-primary" disabled={submitting}>
                  Create
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setShowEventModal(false)}
                >
                  Cancel
                </button>
              </div>
            </form>
          </Modal>
        )}

        {showIndividualModal && (
          <Modal title="Create Individual" onClose={() => setShowIndividualModal(false)}>
            <form onSubmit={handleCreateIndividual}>
              <div>
                <label htmlFor="ind-name">Name</label>
                <input
                  id="ind-name"
                  type="text"
                  value={newIndividual.name}
                  onChange={(e) => setNewIndividual({ ...newIndividual, name: e.target.value })}
                  required
                />
              </div>
              <div>
                <label htmlFor="ind-notes">Notes</label>
                <textarea
                  id="ind-notes"
                  value={newIndividual.notes}
                  onChange={(e) => setNewIndividual({ ...newIndividual, notes: e.target.value })}
                />
              </div>
              <div className="form-actions">
                <button type="submit" className="btn btn-primary" disabled={submitting}>
                  Create
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setShowIndividualModal(false)}
                >
                  Cancel
                </button>
              </div>
            </form>
          </Modal>
        )}
      </div>
    </div>
  );
}

export default DashboardPage;
