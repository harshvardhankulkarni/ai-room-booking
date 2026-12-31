import React, { useState } from 'react';
import Modal from './Modal.jsx';
import { meetingState, upcomingLabel } from '../meetingState.js';
import { useMeetingActions, labelFor, DANGER } from '../meetingActions.jsx';
import { cohostNames, personState } from '../participation.js';
import { prettyDate, toMin, nowISTParts } from '../time.js';

// Groups of actions as they appear on the sheet: the "right now" ones, then changes.
const NOW_ACTIONS = ['accept', 'decline', 'confirm', 'release', 'extend', 'end', 'handover', 'leave', 'join'];
const CHANGE_ACTIONS = ['reinvite', 'reschedule', 'edit', 'host', 'cancel', 'series'];

function statusLine(b, s, now) {
  if (s.phase === 'off') return b.status === 'RELEASED' ? 'Released' : 'Cancelled';
  if (s.phase === 'past') return 'Finished';
  if (s.phase === 'live') return b.checked_in ? 'In progress' : 'Started, not confirmed yet';
  return `${upcomingLabel(b, now)}${s.isHost ? ' · You host' : ''}`;
}

/**
 * One meeting, with everything this person can do with it, wherever it was opened from
 * (Rooms grid, Home, Meetings, links from Cliq and email).
 */
export default function MeetingSheet({
  booking: b, me, users, onClose, onChanged,
}) {
  const [error, setError] = useState('');
  const now = nowISTParts();
  const s = meetingState(b, me, now);
  const [start, dialog] = useMeetingActions({ users, onDone: (msg) => onChanged(msg), onError: setError });
  if (dialog) return dialog;

  const nowActions = s.actions.filter((a) => NOW_ACTIONS.includes(a) && !(a === 'decline' && s.mine && s.mine.response === 'ACCEPTED'));
  const changeActions = s.actions.filter((a) => CHANGE_ACTIONS.includes(a) || (a === 'decline' && !nowActions.includes(a)));
  const declined = b.declined || [];
  const button = (a, i) => (
    <button key={a} type="button" className={DANGER.has(a) ? 'danger' : i === 0 ? 'primary' : 'secondary'} onClick={() => start(a, b)}>
      {labelFor(a, s)}
    </button>
  );

  return (
    <Modal title={b.title} onClose={onClose} variant="drawer">
      <p className={`sheet-status st-${s.phase}`}>{statusLine(b, s, now)}</p>
      <dl className="details">
        <dt>When</dt><dd><strong>{prettyDate(b.date)}, {b.start}–{b.end} IST</strong></dd>
        <dt>Room</dt><dd>{b.room_name}</dd>
        <dt>Type</dt><dd>{b.meeting_type === 'CLIENT' ? `Client meeting with ${b.client_name}` : 'Internal meeting'}</dd>
        <dt>Purpose</dt><dd>{b.purpose}</dd>
        <dt>Host</dt><dd>{s.isHost ? 'You' : b.organizer_name}</dd>
        <dt>People</dt><dd>{b.participants.map((p) => `${p.email === me.email ? 'You' : p.name} (${personState(p)})`).join(', ')}</dd>
        {declined.length > 0 && <><dt>Declined</dt><dd>{declined.map((p) => p.name).join(', ')}</dd></>}
        {cohostNames(b).length > 0 && <><dt>Co-hosts</dt><dd>{cohostNames(b).join(', ')}</dd></>}
        {b.series_id && <><dt>Repeats</dt><dd>Part of a repeating meeting</dd></>}
      </dl>

      {s.actions.includes('confirm') && (
        <p className="sheet-ask">Are you using the room? If nobody confirms, it's released 15 minutes after the start.</p>
      )}
      {s.invited && <p className="sheet-ask">{b.organizer_name} invited you. Your time only counts if you accept.</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {nowActions.length > 0 && <div className="sheet-actions">{nowActions.map(button)}</div>}
      {changeActions.length > 0 && (
        <div className="sheet-change">
          <h3>Change</h3>
          <div className="sheet-actions">{changeActions.map((a) => button(a, 1))}</div>
        </div>
      )}
      {!s.canManage && s.phase === 'upcoming' && !s.actions.length && (
        <p className="muted small">Only the host, {b.organizer_name}, can change this meeting.</p>
      )}
    </Modal>
  );
}
