import React, { useState } from 'react';
import { api } from '../api.js';
import Modal from './Modal.jsx';
import { handoverCandidates } from '../participation.js';

/**
 * Hand the host role to someone in the meeting.
 * leave=true (meeting in progress): the current host leaves now and the new host carries on.
 */
export default function HostDialog({
  booking: b, leave, onClose, onDone,
}) {
  const eligible = handoverCandidates(b);
  const [pick, setPick] = useState(eligible.length === 1 ? eligible[0].email : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function go() {
    setBusy(true);
    setError('');
    try {
      const res = await api(`/bookings/${b.id}/transfer`, { method: 'POST', body: { new_host: pick, leave } });
      const who = eligible.find((p) => p.email === pick).name;
      onDone(leave
        ? `${who} is now the host of "${b.title}". You left at ${res.left_at} IST; your time stops there.`
        : `${who} is now the host of "${b.title}". You stay in the meeting.`);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }

  return (
    <Modal title={leave ? 'Make someone else host and leave' : 'Make someone else host'} onClose={onClose}>
      {eligible.length === 0 ? (
        <p className="warn">Nobody else is in this meeting. {leave ? 'Use End now to finish it and free the room.' : 'Add people first.'}</p>
      ) : (
        <>
          <p className="muted">
            {leave
              ? 'Pick who runs the meeting after you. They can extend or end it. Your time stops now; theirs keeps counting.'
              : 'Pick the new host. You stay in the meeting as a participant.'}
          </p>
          <div className="host-pick" role="radiogroup" aria-label="New host">
            {eligible.map((p) => (
              <label key={p.email} className={pick === p.email ? 'on' : ''}>
                <input type="radio" name="host" checked={pick === p.email} onChange={() => setPick(p.email)} />
                <span>{p.name}</span>
                <small className="muted">{p.response === 'ACCEPTED' ? 'accepted' : 'not answered yet'}</small>
              </label>
            ))}
          </div>
        </>
      )}
      {error && <p className="error">{error}</p>}
      <div className="actions">
        <button type="button" className="secondary" onClick={onClose}>Cancel</button>
        {eligible.length > 0 && (
          <button type="button" className="primary" disabled={!pick || busy} onClick={go}>
            {busy ? 'Working…' : (leave ? 'Make host and leave' : 'Make host')}
          </button>
        )}
      </div>
    </Modal>
  );
}
