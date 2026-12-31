import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import PageBand from '../components/PageBand.jsx';
import BookFlow from '../components/BookFlow.jsx';
import MeetingSheet from '../components/MeetingSheet.jsx';
import Ribbon from '../components/Ribbon.jsx';
import { roomStatus } from '../roomStatus.js';
import { roomSchedule, nextFreeStart } from '../slots.js';
import { dayIsOver } from '../homeDay.js';
import { meetingState } from '../meetingState.js';
import { useMeetingActions, labelFor, DANGER } from '../meetingActions.jsx';
import {
  todayIST, shiftDate, toMin, fromMin, prettyDate,
} from '../time.js';
import { hrefFor } from '../router.js';
import { useRefreshOn } from '../useRefreshOn.js';

const REFRESH_MS = 60000;
const longDay = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', {
  weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC',
});
const greeting = (minutes) => (minutes < 720 ? 'Good morning' : minutes < 1020 ? 'Good afternoon' : 'Good evening');
const dayWord = (date, today) => (date === today ? 'Today' : date === shiftDate(today, 1) ? 'Tomorrow' : prettyDate(date).slice(0, 11));
// The badge on a meeting row: Now, In N min, or nothing.
function badge(b, now) {
  if (b.date !== now.date) return null;
  const s = toMin(b.start) - now.minutes;
  if (s <= 0) return { cls: 'live', text: 'Now' };
  if (s <= 60) return { cls: 'soon', text: `In ${s} min` };
  return null;
}
// Home shows only the actions that matter right now; changes live on the meeting page.
const HOME_ACTIONS = ['confirm', 'release', 'extend', 'end', 'join'];

// Home: what's happening now and next, what needs my answer, and what the rooms are doing.
export default function Today({ me, users }) {
  const today = todayIST();
  const [data, setData] = useState(null);
  const [mine, setMine] = useState(null);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [draft, setDraft] = useState(null);
  const [open, setOpen] = useState(null); // meeting shown on the meeting sheet
  const [later, setLater] = useState(null); // the next open day's rooms, once today is over

  const load = useCallback(() => Promise.all([
    api(`/availability?date=${today}`).then(setData),
    api('/bookings/me').then(setMine),
  ]).then(() => setError('')).catch((e) => setError(e.message)), [today]);

  useEffect(() => {
    load();
    const id = setInterval(() => document.visibilityState === 'visible' && load(), REFRESH_MS);
    return () => clearInterval(id);
  }, [load]);
  useRefreshOn(load);

  // After hours (or on a closed day) the rooms panel shows the next open day instead of a hatched strip.
  const over = Boolean(data && dayIsOver(data));
  useEffect(() => {
    if (!over) { setLater(null); return undefined; }
    let live = true;
    (async () => {
      for (let i = 1; i <= 7; i += 1) {
        const d = await api(`/availability?date=${shiftDate(today, i)}`).catch(() => null);
        if (!live) return;
        if (d && !d.closed) { setLater(d); return; }
      }
    })();
    return () => { live = false; };
  }, [over, today]);

  const done = (msg) => { if (msg) setInfo(msg); setError(''); load(); };
  const [start, dialog] = useMeetingActions({ users, onDone: done, onError: setError });

  const now = data ? data.now : null;
  const nowStamp = now ? `${now.date} ${fromMin(now.minutes)}` : '';
  const panel = over && later ? later : data; // the day the rooms panel shows
  const active = (mine || []).filter((b) => b.status === 'CONFIRMED' && `${b.date} ${b.end}` > nowStamp);
  const invites = now ? active.filter((b) => meetingState(b, me, now).invited) : [];
  const next = active.filter((b) => !invites.includes(b)).slice(0, 3);
  const firstName = me.name.split(/\s+/)[0];

  return (
    <section className="home">
      <PageBand subtitle={longDay(today)} title={`${now ? greeting(now.minutes) : 'Hello'}, ${firstName}`} />
      <div className="page">
        {error && <p className="error" role="alert">{error}</p>}
        {info && <p className="success" role="status">{info}</p>}
        {!data && !error && <p className="muted" role="status">Loading…</p>}

        {data && (
          <section className="home-block" aria-labelledby="h-next">
            <h2 id="h-next">{next.some((b) => badge(b, now) && badge(b, now).cls === 'live') ? 'Now and next' : 'Your next meetings'}</h2>
            {!next.length && <p className="empty">Nothing coming up. Book a room when you need one.</p>}
            {next.length > 0 && (
              <ul className="rows">
                {next.map((b) => {
                  const s = meetingState(b, me, now);
                  const tag = badge(b, now);
                  const acts = s.actions.filter((a) => HOME_ACTIONS.includes(a)).slice(0, 2);
                  return (
                    <li key={b.id} className={`mrow${tag && tag.cls === 'live' ? ' mrow-live' : ''}`}>
                      <div className="row-time">
                        <strong>{b.start}</strong>
                        <small>{b.date === today ? `to ${b.end}` : dayWord(b.date, today)}</small>
                      </div>
                      <div className="row-body">
                        <h3>
                          <button type="button" className="row-title" onClick={() => setOpen(b)}>{b.title}</button>
                          {tag && <span className={`tag tag-${tag.cls}`}>{tag.text}</span>}
                        </h3>
                        <p className="row-meta">
                          {b.room_name}{b.meeting_type === 'CLIENT' ? `, ${b.client_name}` : ''}
                          {b.participants.length > 1 ? `, ${b.participants.length} people` : ''}
                        </p>
                        {s.actions.includes('confirm') && <p className="row-ask">Confirm you're using the room, or it's released 15 minutes after the start.</p>}
                        <div className="row-actions">
                          {acts.map((a, i) => (
                            <button key={a} type="button" className={DANGER.has(a) ? 'danger' : i === 0 ? 'primary' : 'secondary'} onClick={() => start(a, b)}>
                              {labelFor(a, s)}
                            </button>
                          ))}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {active.length > next.length + invites.length && <a className="more-link" href={hrefFor('meetings')}>All my meetings</a>}
          </section>
        )}

        {invites.length > 0 && (
          <section className="home-block" aria-labelledby="h-invites">
            <h2 id="h-invites">Needs your answer <span className="count-pill">{invites.length}</span></h2>
            <ul className="invites">
              {invites.map((b) => (
                <li key={b.id} className="invite-card">
                  <p className="invite-when">{dayWord(b.date, today)}, {b.start}–{b.end}</p>
                  <h3><button type="button" className="row-title" onClick={() => setOpen(b)}>{b.title}</button></h3>
                  <p className="row-meta">{b.room_name}. {b.organizer_name} invited you.</p>
                  <div className="row-actions">
                    <button type="button" className="primary" onClick={() => start('accept', b)}>Accept</button>
                    <button type="button" className="danger" onClick={() => start('decline', b)}>Decline</button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        {data && (
          <section className="home-block rooms-panel" aria-labelledby="h-rooms">
            <h2 id="h-rooms">{panel.date === today ? 'Rooms right now' : `Rooms on ${prettyDate(panel.date).slice(0, 11)}`}</h2>
            {panel.rooms.map((room) => {
              const st = roomStatus(panel, room, me);
              const from = panel.date === today
                ? nextFreeStart(roomSchedule(panel, room.id), Math.floor(data.now.minutes / data.slot_minutes) * data.slot_minutes)
                : nextFreeStart(roomSchedule(panel, room.id), toMin(panel.office_start));
              return (
                <div key={room.id} className="room-line">
                  <div className="room-head">
                    <h3>{room.name} <span>up to {room.max_people} people</span></h3>
                    <p className={`room-state st-${st.state}`}>{st.text}{st.who ? `, ${st.who}` : ''}</p>
                  </div>
                  {from !== null && !panel.closed
                    ? (panel.date === today && from <= data.now.minutes
                      ? <button type="button" className="primary room-book" onClick={() => setDraft({
                        room, start: from, date: panel.date, data: panel,
                      })}>Book now</button>
                      : <button type="button" className="secondary room-book" onClick={() => setDraft({
                        room, start: from, date: panel.date, data: panel,
                      })}>Book from {fromMin(from)}</button>)
                    : <p className="muted small room-book">{panel.date === today ? 'No free time left today' : 'No free time that day'}</p>}
                  <Ribbon
                    data={panel}
                    room={room}
                    me={me}
                    onBooking={setOpen}
                    onFree={(startAt) => setDraft({
                      room, start: startAt, date: panel.date, data: panel,
                    })}
                  />
                </div>
              );
            })}
            <p className="legend" aria-hidden="true">
              <span><i className="sw mine" />Yours</span>
              <span><i className="sw busy" />Someone else</span>
              <span><i className="sw free" />Free</span>
              <span><i className="sw now" />Now</span>
            </p>
          </section>
        )}
      </div>

      {draft && data && (
        <BookFlow
          me={me}
          users={users}
          initial={{ ...draft, date: draft.date || data.date, data: draft.data || data }}
          onClose={() => setDraft(null)}
          onBooked={(msg) => { setDraft(null); done(msg); window.dispatchEvent(new Event('bookings:changed')); }}
        />
      )}
      {open && <MeetingSheet booking={open} me={me} users={users} onClose={() => setOpen(null)} onChanged={(msg) => { setOpen(null); done(msg); }} />}
      {dialog}
    </section>
  );
}
