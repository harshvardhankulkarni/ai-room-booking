import React, { useState } from 'react';
import { api } from '../api.js';
import Modal from './Modal.jsx';
import PeoplePicker from './PeoplePicker.jsx';
import ClientPicker from './ClientPicker.jsx';
import { prettyDate } from '../time.js';

const MAX_PEOPLE = 10;

// Edit a booked meeting: its details (name, type, purpose) and its people, including
// re-inviting anyone who declined. Room / date / time change through Reschedule.
export default function EditMeeting({
  booking, users, onClose, onSaved,
}) {
  const [title, setTitle] = useState(booking.title);
  const [meetingType, setMeetingType] = useState(booking.meeting_type || 'INTERNAL');
  const [clientName, setClientName] = useState(booking.client_name || '');
  const [crmAccount, setCrmAccount] = useState(booking.crm_account_id || '');
  const [purpose, setPurpose] = useState(booking.purpose || '');
  const coPartners = (b) => b.participants.filter((p) => p.role === 'CO_PARTNER').map((p) => p.email);
  const [current, setCurrent] = useState(booking); // refreshed after a re-invite
  const [people, setPeople] = useState(coPartners(booking));
  const [busy, setBusy] = useState(false);
  const [inviting, setInviting] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');

  const detailsChanged = title.trim() !== booking.title
    || meetingType !== (booking.meeting_type || 'INTERNAL')
    || (meetingType === 'CLIENT' && clientName.trim() !== (booking.client_name || ''))
    || purpose.trim() !== (booking.purpose || '');
  const before = coPartners(current);
  const peopleChanged = people.length !== before.length || people.some((e) => !before.includes(e));
  const invitedState = (email) => {
    const p = current.participants.find((x) => x.email === email);
    return p && p.response === 'INVITED' ? 'awaiting reply' : '';
  };

  async function reinvite(person) {
    setInviting(person.email);
    setError('');
    setNote('');
    try {
      const updated = await api(`/bookings/${booking.id}/reinvite`, { method: 'POST', body: { email: person.email } });
      setCurrent(updated);
      setPeople((list) => (list.includes(person.email) ? list : [...list, person.email]));
      setNote(`${person.name} was invited again. They'll get a new invitation to accept or decline.`);
    } catch (e) {
      setError(e.message);
    } finally {
      setInviting('');
    }
  }

  async function save(e) {
    e.preventDefault();
    if (!detailsChanged && !peopleChanged) { onSaved(note ? 'Invitation sent again.' : 'Nothing to change.'); return; }
    setBusy(true);
    setError('');
    try {
      if (detailsChanged) {
        await api(`/bookings/${booking.id}/details`, {
          method: 'PATCH',
          body: {
            title, meeting_type: meetingType, client_name: meetingType === 'CLIENT' ? clientName : '', crm_account_id: meetingType === 'CLIENT' ? crmAccount : '', purpose,
          },
        });
      }
      if (peopleChanged) await api(`/bookings/${booking.id}/participants`, { method: 'PATCH', body: { participants: people } });
      onSaved('Saved. Everyone in the meeting was told what changed.');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const declined = (current.declined || []).filter((p) => !people.includes(p.email));

  return (
    <Modal title="Edit meeting" onClose={onClose}>
      <form className="form edit-meeting" onSubmit={save} noValidate>
        <p className="muted small">{booking.room_name}, {prettyDate(booking.date)}, {booking.start}–{booking.end} IST. Use Reschedule to change the room or time.</p>
        <label>
          Meeting title
          <input type="text" value={title} maxLength={120} required onChange={(e) => setTitle(e.target.value)} />
        </label>
        <fieldset className="segmented">
          <legend>Meeting with</legend>
          <label className={meetingType === 'INTERNAL' ? 'on' : ''}>
            <input type="radio" name="edit-mtype" value="INTERNAL" checked={meetingType === 'INTERNAL'} onChange={() => setMeetingType('INTERNAL')} />
            Internal team
          </label>
          <label className={meetingType === 'CLIENT' ? 'on' : ''}>
            <input type="radio" name="edit-mtype" value="CLIENT" checked={meetingType === 'CLIENT'} onChange={() => setMeetingType('CLIENT')} />
            Client
          </label>
        </fieldset>
        {meetingType === 'CLIENT' && (
          <label>
            Client
            <ClientPicker value={clientName} account={crmAccount} onChange={(name, account) => { setClientName(name); setCrmAccount(account); }} />
          </label>
        )}
        <label>
          Purpose
          <textarea value={purpose} maxLength={500} rows={2} required onChange={(e) => setPurpose(e.target.value)} />
        </label>

        <div className="label-row">
          <span>People</span>
          <span className="count">{people.length + 1} / {MAX_PEOPLE} people</span>
        </div>
        <PeoplePicker users={users} value={people} onChange={setPeople} exclude={booking.organizer_email} maxCoPartners={MAX_PEOPLE - 1} />
        {people.some(invitedState) && (
          <p className="small muted">Awaiting reply: {people.filter(invitedState).map((e) => (users.find((u) => u.email === e) || { name: e }).name).join(', ')}</p>
        )}

        {declined.length > 0 && (
          <div className="declined-list">
            <span className="declined-head">Declined</span>
            <ul>
              {declined.map((p) => (
                <li key={p.email}>
                  <span>{p.name}</span>
                  <button type="button" className="secondary" disabled={Boolean(inviting) || people.length + 1 >= MAX_PEOPLE} onClick={() => reinvite(p)}>
                    {inviting === p.email ? 'Inviting…' : 'Re-invite'}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {note && <p className="success">{note}</p>}
        {error && <p className="error">{error}</p>}
        <div className="actions">
          <button type="button" className="secondary" onClick={onClose}>Close</button>
          <button type="submit" className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>
        </div>
      </form>
    </Modal>
  );
}
