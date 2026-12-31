import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { todayIST, shiftDate, prettyDate } from '../time.js';
import PageBand from '../components/PageBand.jsx';
import AdminRooms from '../components/AdminRooms.jsx';
import HolidaysAdmin from '../components/HolidaysAdmin.jsx';
import ZohoAdmin from '../components/ZohoAdmin.jsx';
import { hrefFor } from '../router.js';

const SECTIONS = [['rooms', 'Rooms'], ['holidays', 'Holidays'], ['limits', 'Booking limits'], ['activity', 'Activity log'], ['zoho', 'Zoho accounts']];

export default function Admin({ route }) {
  const asked = route && route.section;
  const section = SECTIONS.some(([id]) => id === asked) ? asked : 'rooms';
  return (
    <section>
      <PageBand title="Admin" subtitle="Rooms, holidays, limits and activity">
        <div className="band-tools">
          <nav className="subnav" aria-label="Admin sections">
            {SECTIONS.map(([id, label]) => (
              <a key={id} href={hrefFor('admin', { section: id })} aria-current={section === id ? 'page' : undefined} className="subnav-link">{label}</a>
            ))}
          </nav>
        </div>
      </PageBand>
      <div className="page">
      {section === 'rooms' && <AdminRooms />}
      {section === 'holidays' && <HolidaysAdmin />}
      {section === 'limits' && <Limits />}
      {section === 'activity' && <Activity />}
      {section === 'zoho' && <ZohoAdmin />}
      </div>
    </section>
  );
}

function Limits() {
  const [limits, setLimits] = useState(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => { api('/admin/limits').then(setLimits).catch((e) => setError(e.message)); }, []);
  if (!limits) return <p className="muted">{error || 'Loading…'}</p>;

  async function save(e) {
    e.preventDefault();
    setError('');
    setSaved(false);
    try {
      setLimits(await api('/admin/limits', { method: 'PUT', body: limits }));
      setSaved(true);
    } catch (err) {
      setError(err.message);
    }
  }
  const set = (k) => (e) => setLimits({ ...limits, [k]: Number(e.target.value) });

  return (
    <form className="form narrow" onSubmit={save}>
      <p className="muted small">Fair use, so one person can't hold the rooms. Enter 0 for no limit. Admins are never limited.</p>
      <div className="row">
        <label>Max room hours per person per week<input type="number" min="0" max="1000" value={limits.max_hours_per_week} onChange={set('max_hours_per_week')} /></label>
        <label>Max upcoming bookings per person<input type="number" min="0" max="1000" value={limits.max_future_bookings} onChange={set('max_future_bookings')} /></label>
      </div>
      {error && <p className="error">{error}</p>}
      {saved && <p className="success">Saved.</p>}
      <div className="actions"><button type="submit" className="primary">Save limits</button></div>
    </form>
  );
}

const ACTIONS = {
  BOOKED: 'Booked', CANCELLED: 'Cancelled', RESCHEDULED: 'Rescheduled', EXTENDED: 'Extended', ENDED: 'Ended early',
  PEOPLE_CHANGED: 'People changed', CONFIRMED_IN_USE: 'Confirmed in use', AUTO_RELEASED: 'Auto-released',
  ROOM_ADDED: 'Room added', ROOM_UPDATED: 'Room updated', HOLIDAY_ADDED: 'Holiday added', HOLIDAY_REMOVED: 'Holiday removed', LIMITS_CHANGED: 'Limits changed',
};

function Activity() {
  const [from, setFrom] = useState(shiftDate(todayIST(), -7));
  const [to, setTo] = useState(todayIST());
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setRows(null);
    api(`/admin/audit?from=${from}&to=${to}`).then(setRows).catch((e) => setError(e.message));
  }, [from, to]);

  const describe = (d) => Object.entries(d || {}).filter(([, v]) => v !== undefined && v !== '' && !(Array.isArray(v) && !v.length))
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`).join(' · ');

  return (
    <>
      <div className="toolbar">
        <input type="date" aria-label="From" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} />
        <span>to</span>
        <input type="date" aria-label="To" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} />
      </div>
      {error && <p className="error">{error}</p>}
      {!rows && !error && <p className="muted">Loading…</p>}
      {rows && (
        <div className="table-wrap">
          <table className="table cards-on-phone">
            <thead><tr><th>Action</th><th>When</th><th>By</th><th>Booking</th><th>Details</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="card-title">{ACTIONS[r.action] || r.action}</td><td data-label="When">{r.at}</td><td data-label="By">{r.actor}{r.via !== 'web' ? ` (${r.via})` : ''}</td>
                  <td data-label="Booking">{r.booking_id ? `#${r.booking_id}` : ''}</td><td className="wrap" data-label="Details">{describe(r.details)}</td>
                </tr>
              ))}
              {!rows.length && <tr><td colSpan={5} className="muted">No activity in this period.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
