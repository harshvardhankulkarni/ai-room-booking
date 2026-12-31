import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { useRefreshOn } from '../useRefreshOn.js';
import PageBand from '../components/PageBand.jsx';
import MeetingSheet from '../components/MeetingSheet.jsx';
import { meetingState } from '../meetingState.js';
import { useMeetingActions, labelFor, DANGER } from '../meetingActions.jsx';
import {
  prettyDate, toMin, fromMin, durationLabel, nowISTParts, shiftDate,
} from '../time.js';

// Why a meeting didn't happen, in plain words.
function statusText(b) {
  switch (b.cancel_reason) {
    case 'ROOM_DISABLED': return 'Cancelled: room out of service';
    case 'ROOM_REMOVED': return 'Cancelled: room removed';
    case 'ORGANIZER_LEFT': return 'Cancelled: host left';
    case 'SERIES_CANCELLED': return 'Cancelled with the series';
    case 'NOT_CONFIRMED': return `Released: nobody confirmed by ${fromMin(toMin(b.start) + 15)}`;
    default: return b.status === 'RELEASED' ? 'Released' : 'Cancelled';
  }
}
// The one action a row offers (everything else is on the meeting page).
const ROW_ACTIONS = ['confirm', 'extend', 'join'];

// Meetings: Upcoming (incl. in progress) and History tabs; each row opens the meeting page.
export default function MyBookings({ me, users, route }) {
  const focusId = route && route.params && route.params.id;
  const [list, setList] = useState(null);
  const [tab, setTab] = useState('upcoming');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [sheetId, setSheetId] = useState(focusId || null); // a link to one meeting opens its page

  const load = useCallback(() => api('/bookings/me').then(setList).catch((e) => setError(e.message)), []);
  useRefreshOn(load);
  useEffect(() => {
    load();
    const id = setInterval(() => document.visibilityState === 'visible' && load(), 60000);
    const onVisible = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  const done = (msg) => { if (msg) setInfo(msg); setError(''); load(); };
  const [start, dialog] = useMeetingActions({ users, onDone: done, onError: setError });

  if (!list) return <><PageBand title="Meetings" /><div className="page"><p className="muted" role="status">{error || 'Loading…'}</p></div></>;

  const now = nowISTParts();
  const stamp = `${now.date} ${fromMin(now.minutes)}`;
  const upcoming = list.filter((b) => b.status === 'CONFIRMED' && `${b.date} ${b.end}` > stamp);
  const history = list.filter((b) => !upcoming.includes(b)).reverse();
  const shown = tab === 'upcoming' ? upcoming : history;
  const sheetFor = sheetId ? list.find((b) => String(b.id) === String(sheetId)) : null;
  const dayLabel = (d) => (d === now.date ? 'Today' : d === shiftDate(now.date, 1) ? 'Tomorrow' : prettyDate(d).slice(0, 11));
  const groups = shown.reduce((acc, b) => {
    const last = acc[acc.length - 1];
    if (last && last.date === b.date) last.items.push(b);
    else acc.push({ date: b.date, items: [b] });
    return acc;
  }, []);

  const row = (b) => {
    const s = meetingState(b, me, now);
    const live = s.phase === 'live';
    const soonMin = b.date === now.date ? toMin(b.start) - now.minutes : null;
    const main = s.invited ? ['accept', 'decline'] : s.actions.filter((a) => ROW_ACTIONS.includes(a)).slice(0, 1);
    const host = s.isHost ? 'You host' : `Host: ${b.organizer_name}`;
    const others = b.participants.length - 1;
    return (
      <li key={b.id} className={`mrow${live ? ' mrow-live' : ''}${b.status !== 'CONFIRMED' ? ' mrow-off' : ''}${String(b.id) === String(focusId) ? ' mrow-focus' : ''}`}>
        <div className="row-time">
          <strong>{b.start}</strong>
          <small>to {b.end}</small>
        </div>
        <div className="row-body">
          <h3>
            <button type="button" className="row-title" onClick={() => setSheetId(b.id)}>{b.title}</button>
            {live && <span className="tag tag-live">Now</span>}
            {!live && s.phase === 'upcoming' && soonMin !== null && soonMin <= 60 && <span className="tag tag-soon">In {soonMin} min</span>}
            {s.invited && <span className="tag tag-ask">Needs your answer</span>}
            {b.status !== 'CONFIRMED' && <span className="tag tag-off">{statusText(b)}</span>}
            {b.series_id && <span className="tag tag-plain">Repeats</span>}
          </h3>
          <p className="row-meta">
            {b.room_name}, {durationLabel(toMin(b.end) - toMin(b.start))}. {b.meeting_type === 'CLIENT' ? `Client: ${b.client_name}` : 'Internal'}. {host}{others > 0 ? `, ${others} ${others === 1 ? 'other' : 'others'}` : ''}.
            {b.ended_at ? ` Ended at ${b.ended_at}.` : ''}
          </p>
          <div className="row-actions">
            {main.map((a, i) => (
              <button key={a} type="button" className={DANGER.has(a) ? 'danger' : i === 0 ? 'primary' : 'secondary'} onClick={() => start(a, b)}>{labelFor(a, s)}</button>
            ))}
          </div>
        </div>
      </li>
    );
  };

  return (
    <section>
      <PageBand title="Meetings" subtitle={tab === 'history' ? 'Last 30 days. Times in IST.' : `${upcoming.length} upcoming. Times in IST.`}>
        <div className="band-tools">
          <div className="seg" role="tablist" aria-label="Meetings">
            {[['upcoming', `Upcoming (${upcoming.length})`], ['history', 'History']].map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>{label}</button>
            ))}
          </div>
        </div>
      </PageBand>
      <div className="page" role="tabpanel" aria-label={tab === 'upcoming' ? 'Upcoming' : 'History'}>
        {error && <p className="error" role="alert">{error}</p>}
        {info && <p className="success" role="status">{info}</p>}
        {tab === 'history' && <p className="muted small">The last 30 days, including cancelled and released meetings.</p>}
        {!shown.length && <p className="empty">{tab === 'upcoming' ? 'No upcoming meetings. Book a room when you need one.' : 'Nothing in the last 30 days.'}</p>}
        {groups.map((g) => (
          <section key={g.date} className="day-group" aria-label={dayLabel(g.date)}>
            <h2 className="day-h">{dayLabel(g.date)}</h2>
            <ul className="rows">{g.items.map(row)}</ul>
          </section>
        ))}
      </div>
      {sheetFor && (
        <MeetingSheet
          booking={sheetFor}
          me={me}
          users={users}
          onClose={() => setSheetId(null)}
          onChanged={(msg) => { setSheetId(null); done(msg); }}
        />
      )}
      {dialog}
    </section>
  );
}
