import React, { useState } from 'react';
import Modal from './Modal.jsx';
import { prettyDate } from '../time.js';

/** Shown right after a booking: everything people need, times marked IST, online link when there is one. */
export default function BookedDetails({ booking: b, users, onDone }) {
  const [copied, setCopied] = useState(false);
  const nameOf = (e) => (users.find((u) => u.email === e) || {}).name || e;
  const when = `${prettyDate(b.date)}, ${b.start}–${b.end} IST`;
  const online = b.online_mode === 'EXISTING' ? b.meeting_link
    : b.online_mode === 'ZOHO' ? (b.meeting_link || 'Zoho Meeting: link arrives on Cliq and email within a minute')
      : 'In person only';
  const people = b.participants.map((p) => p.name).join(', ');
  const text = [
    b.title, `Room: ${b.room_name}`, `When: ${when}`,
    `Type: ${b.meeting_type === 'CLIENT' ? `Client meeting with ${b.client_name}` : 'Internal meeting'}`,
    `Purpose: ${b.purpose}`, `People: ${people}`, `Online: ${online}`,
  ].join('\n');

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch (e) {
      setCopied(false);
    }
  }

  return (
    <Modal title="Room booked" onClose={onDone}>
      <div className="booked">
        <p className="booked-title">{b.title}</p>
        <dl className="details">
          <dt>Room</dt><dd>{b.room_name}</dd>
          <dt>When</dt><dd><strong>{when}</strong></dd>
          <dt>Type</dt><dd>{b.meeting_type === 'CLIENT' ? `Client meeting with ${b.client_name}` : 'Internal meeting'}</dd>
          <dt>Purpose</dt><dd>{b.purpose}</dd>
          <dt>People</dt><dd>{people}</dd>
          <dt>Online</dt>
          <dd>
            {b.online_mode === 'EXISTING' && <a href={b.meeting_link} target="_blank" rel="noreferrer">{b.meeting_link}</a>}
            {b.online_mode === 'ZOHO' && (b.meeting_link
              ? <a href={b.meeting_link} target="_blank" rel="noreferrer">Join Zoho Meeting</a>
              : <span>A Zoho Meeting is being created. The link arrives on Cliq and email within a minute and shows in Meetings.</span>)}
            {(!b.online_mode || b.online_mode === 'NONE') && 'In person only'}
          </dd>
          {b.cohosts && b.cohosts.length > 0 && <><dt>Co-hosts</dt><dd>{b.cohosts.map(nameOf).join(', ')}</dd></>}
          {b.guests && b.guests.length > 0 && <><dt>Guests</dt><dd>{b.guests.join(', ')}</dd></>}
        </dl>
        <p className="muted small">Everyone in the meeting gets these details on Cliq and by email. You'll be asked 15 minutes before the start whether you're using the room.</p>
      </div>
      <div className="actions">
        <button type="button" className="secondary" onClick={copy}>{copied ? 'Copied' : 'Copy details'}</button>
        <button type="button" className="primary" onClick={onDone}>Done</button>
      </div>
    </Modal>
  );
}
