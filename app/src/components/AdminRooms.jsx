import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import Modal from './Modal.jsx';
import ConfirmDialog from './ConfirmDialog.jsx';

const AMENITIES = ['TV / display', 'Video conferencing', 'Whiteboard', 'Projector', 'Speakerphone', 'Power outlets'];
const EMPTY = {
  name: '', location: 'Main office', floor: '', max_people: 6, amenities: '', is_active: true,
};
const splitAmenities = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);

export default function AdminRooms() {
  const [rooms, setRooms] = useState(null);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [editing, setEditing] = useState(null); // {} = new room, room = edit
  const [confirm, setConfirm] = useState(null); // { kind: 'deactivate'|'delete', room, upcoming }

  const load = useCallback(() => api('/admin/rooms').then(setRooms).catch((e) => setError(e.message)), []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!toast) return undefined;
    const id = setTimeout(() => setToast(''), 6000);
    return () => clearTimeout(id);
  }, [toast]);

  async function ask(kind, room) {
    setError('');
    try {
      const { count } = await api(`/admin/rooms/${room.id}/upcoming`);
      setConfirm({ kind, room, upcoming: count });
    } catch (e) {
      setError(e.message);
    }
  }

  async function activate(room) {
    setError('');
    try {
      await api(`/admin/rooms/${room.id}/active`, { method: 'POST', body: { active: true } });
      setToast(`${room.name} is open for booking again.`);
      load();
    } catch (e) {
      setError(e.message);
    }
  }

  const cancelledText = (n) => (n ? ` ${n} upcoming ${n === 1 ? 'meeting was' : 'meetings were'} cancelled and the organizers were offered other rooms.` : '');

  return (
    <>
      <div className="section-bar">
        <div>
          <h2>Rooms</h2>
          <p className="muted small">{rooms ? `${rooms.filter((r) => r.is_active).length} open for booking, ${rooms.filter((r) => !r.is_active).length} deactivated` : ' '}</p>
        </div>
        <button type="button" className="primary" onClick={() => setEditing({})}>Add room</button>
      </div>
      {error && <p className="error">{error}</p>}
      {!rooms && !error && <p className="muted">Loading rooms…</p>}

      {rooms && (
        <ul className="room-list">
          {rooms.map((r) => (
            <li key={r.id} className={r.is_active ? 'room-row' : 'room-row off'}>
              <div className="room-main">
                <div className="room-name">
                  {r.name}
                  <span className={r.is_active ? 'state on' : 'state'}>{r.is_active ? 'Open for booking' : 'Deactivated'}</span>
                </div>
                <div className="room-where">
                  {[r.location || 'Main office', r.floor && `Floor ${r.floor}`].filter(Boolean).join(', ')}
                </div>
                {splitAmenities(r.amenities).length > 0 && (
                  <div className="amenity-tags">
                    {splitAmenities(r.amenities).map((a) => <span key={a}>{a}</span>)}
                  </div>
                )}
              </div>
              <div className="room-cap">
                <span className="cap-num">{r.max_people}</span>
                <span className="muted small">{r.max_people === 1 ? 'person' : 'people'}</span>
              </div>
              <div className="room-actions">
                <button type="button" className="secondary" onClick={() => setEditing(r)}>Edit</button>
                {r.is_active
                  ? <button type="button" className="secondary" onClick={() => ask('deactivate', r)}>Deactivate</button>
                  : <button type="button" className="secondary" onClick={() => activate(r)}>Activate</button>}
                <button type="button" className="danger" onClick={() => ask('delete', r)}>Delete</button>
              </div>
            </li>
          ))}
          {!rooms.length && (
            <li className="room-empty">
              <p>No rooms yet.</p>
              <button type="button" className="primary" onClick={() => setEditing({})}>Add the first room</button>
            </li>
          )}
        </ul>
      )}

      {editing && (
        <RoomForm
          room={editing}
          offices={[...new Set(['Main office', ...(rooms || []).map((r) => r.location).filter(Boolean)])]}
          onClose={() => setEditing(null)}
          onSaved={(msg) => { setEditing(null); setToast(msg); load(); }}
        />
      )}

      {confirm && confirm.kind === 'deactivate' && (
        <ConfirmDialog
          title={`Deactivate ${confirm.room.name}?`}
          confirmLabel="Deactivate room"
          danger
          onClose={() => setConfirm(null)}
          onConfirm={async () => {
            const res = await api(`/admin/rooms/${confirm.room.id}/active`, { method: 'POST', body: { active: false } });
            setConfirm(null);
            setToast(`${confirm.room.name} is deactivated.${cancelledText(res.cancelled)}`);
            load();
          }}
        >
          <p>Nobody can book it until you activate it again. It stays in reports.</p>
          {confirm.upcoming > 0
            ? <p className="warn">{confirm.upcoming} upcoming {confirm.upcoming === 1 ? 'meeting' : 'meetings'} will be cancelled. Organizers get a message with free alternatives.</p>
            : <p className="muted">It has no upcoming meetings.</p>}
        </ConfirmDialog>
      )}

      {confirm && confirm.kind === 'delete' && (
        <ConfirmDialog
          title={`Delete ${confirm.room.name}?`}
          confirmLabel="Delete room"
          danger
          onClose={() => setConfirm(null)}
          onConfirm={async () => {
            const res = await api(`/admin/rooms/${confirm.room.id}`, { method: 'DELETE' });
            setConfirm(null);
            setToast(`${confirm.room.name} is deleted.${res.deleted === 'archived' ? ' Its past meetings stay in reports.' : ''}${cancelledText(res.cancelled)}`);
            load();
          }}
        >
          <p>The room disappears from booking and admin. Past meetings in it stay in reports and history. This can't be undone; to pause a room instead, deactivate it.</p>
          {confirm.upcoming > 0
            ? <p className="warn">{confirm.upcoming} upcoming {confirm.upcoming === 1 ? 'meeting' : 'meetings'} will be cancelled. Organizers get a message with free alternatives.</p>
            : <p className="muted">It has no upcoming meetings.</p>}
        </ConfirmDialog>
      )}

      {toast && <div className="toast" role="status">{toast}</div>}
    </>
  );
}

const NEW_OFFICE = '__new__';

function RoomForm({
  room, offices, onClose, onSaved,
}) {
  const isNew = !room.id;
  const [form, setForm] = useState({ ...EMPTY, ...room });
  const chosen = splitAmenities(form.amenities);
  const [other, setOther] = useState(chosen.filter((a) => !AMENITIES.includes(a)).join(', '));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [newOffice, setNewOffice] = useState(false);
  const set = (k, v) => setForm({ ...form, [k]: v });
  const officeList = [...new Set([...offices, form.location].filter(Boolean))];
  const toggle = (a) => {
    const base = chosen.filter((x) => AMENITIES.includes(x));
    set('amenities', (base.includes(a) ? base.filter((x) => x !== a) : [...base, a]).join(', '));
  };

  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    const amenities = [...chosen.filter((x) => AMENITIES.includes(x)), ...splitAmenities(other)].join(', ');
    const body = {
      name: form.name, location: form.location, floor: form.floor, max_people: Number(form.max_people), amenities, is_active: form.is_active,
    };
    try {
      if (isNew) await api('/admin/rooms', { method: 'POST', body });
      else await api(`/admin/rooms/${room.id}`, { method: 'PUT', body: { ...body, is_active: room.is_active } });
      onSaved(isNew ? `${form.name} added.` : `${form.name} saved.`);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <Modal title={isNew ? 'Add a room' : `Edit ${room.name}`} onClose={onClose}>
      <form className="form" onSubmit={save}>
        <label>
          Room name
          <input value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Board Room" maxLength={80} required autoFocus />
        </label>
        <div className="row">
          {!newOffice ? (
            <label>
              Office
              <select
                value={form.location || 'Main office'}
                onChange={(e) => {
                  if (e.target.value === NEW_OFFICE) { setNewOffice(true); set('location', ''); } else set('location', e.target.value);
                }}
              >
                {officeList.map((o) => <option key={o} value={o}>{o}</option>)}
                <option value={NEW_OFFICE}>+ Add new office…</option>
              </select>
            </label>
          ) : (
            <label>
              New office
              <span className="inline-input">
                <input value={form.location} onChange={(e) => set('location', e.target.value)} placeholder="e.g. Mumbai office" autoFocus required />
                <button type="button" className="link" onClick={() => { setNewOffice(false); set('location', 'Main office'); }}>Pick existing</button>
              </span>
            </label>
          )}
          <label className="narrow-field">Floor<input value={form.floor} onChange={(e) => set('floor', e.target.value)} placeholder="e.g. 2" /></label>
        </div>
        <div className="field">
          <span className="field-label">Fits up to</span>
          <div className="stepper">
            <button type="button" aria-label="Fewer people" onClick={() => set('max_people', Math.max(1, Number(form.max_people) - 1))}>−</button>
            <output aria-live="polite">{form.max_people} {Number(form.max_people) === 1 ? 'person' : 'people'}</output>
            <button type="button" aria-label="More people" onClick={() => set('max_people', Math.min(10, Number(form.max_people) + 1))}>+</button>
          </div>
          <span className="muted small">Bookings in this room are limited to this many people (max 10).</span>
        </div>
        <div className="field">
          <span className="field-label">Equipment</span>
          <div className="amenity-toggles">
            {AMENITIES.map((a) => (
              <button key={a} type="button" aria-pressed={chosen.includes(a)} className={chosen.includes(a) ? 'toggle on' : 'toggle'} onClick={() => toggle(a)}>{a}</button>
            ))}
          </div>
          <input value={other} onChange={(e) => setOther(e.target.value)} placeholder="Anything else, comma separated" />
        </div>
        {isNew && (
          <label className="check">
            <input type="checkbox" checked={form.is_active} onChange={(e) => set('is_active', e.target.checked)} />
            Open for booking straight away
          </label>
        )}
        {error && <p className="error">{error}</p>}
        <div className="actions">
          <button type="button" className="secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary" disabled={busy || !form.name.trim()}>{busy ? 'Saving…' : (isNew ? 'Add room' : 'Save changes')}</button>
        </div>
      </form>
    </Modal>
  );
}
