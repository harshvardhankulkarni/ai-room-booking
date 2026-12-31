import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { useRefreshOn } from '../useRefreshOn.js';
import Grid from '../components/Grid.jsx';
import BookFlow from '../components/BookFlow.jsx';
import MeetingSheet from '../components/MeetingSheet.jsx';
import PageBand from '../components/PageBand.jsx';
import WeekView, { weekStart } from '../components/WeekView.jsx';
import { roomStatus } from '../roomStatus.js';
import {
  todayIST, shiftDate, toMin, firstOpenMinute,
} from '../time.js';

// Each refresh reads the Data Store, which Catalyst meters; refresh once a minute, only while visible.
const REFRESH_MS = 60000;
const longDate = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const weekdayName = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });

export default function BookPage({ me, users, route }) {
  const asked = route && route.params && route.params.date;
  const [date, setDate] = useState(() => (/^\d{4}-\d{2}-\d{2}$/.test(asked || '') && asked >= todayIST() ? asked : todayIST()));
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState(null);
  const [viewing, setViewing] = useState(null);
  const [toast, setToast] = useState('');
  const [view, setView] = useState(route && route.params && route.params.view === 'week' ? 'week' : 'day');
  const [refreshKey, setRefreshKey] = useState(0);

  const load = useCallback(() => api(`/availability?date=${date}`)
    .then((d) => { setData(d); setError(''); })
    .catch((e) => setError(e.message)), [date]);

  // Keep the grid live so slots others just booked show as allocated.
  useRefreshOn(load);
  useEffect(() => {
    load();
    const id = setInterval(() => document.visibilityState === 'visible' && load(), REFRESH_MS);
    const onVisible = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  useEffect(() => {
    if (!toast) return undefined;
    const id = setTimeout(() => setToast(''), 6000);
    return () => clearTimeout(id);
  }, [toast]);

  const today = todayIST();
  const nextMonday = shiftDate(today, ((8 - new Date(`${today}T00:00:00Z`).getUTCDay()) % 7) || 7);
  const quick = [['Today', today], ['Tomorrow', shiftDate(today, 1)], ['Next Monday', nextMonday], ['In a week', shiftDate(today, 7)]];
  const firstOpen = data ? Math.max(toMin(data.office_start), firstOpenMinute(data.date, data.now, data.slot_minutes)) : 0;
  const dayOver = Boolean(data && !data.closed && data.date === today && firstOpen + data.min_duration > toMin(data.office_end));

  // Opened without a date after hours: start on tomorrow instead of an empty, hatched day.
  const autoMoved = useRef(false);
  useEffect(() => {
    if (autoMoved.current || asked || !data || data.date !== today) return;
    autoMoved.current = true;
    if (dayOver) setDate(shiftDate(today, 1));
  }, [data, dayOver]); // eslint-disable-line react-hooks/exhaustive-deps
  const wk = weekStart(date);
  const step = view === 'week' ? 7 : 1;

  const actions = (
    <>
      <div className="seg" role="group" aria-label="View">
        <button type="button" className={view === 'day' ? 'on' : ''} aria-pressed={view === 'day'} onClick={() => setView('day')}>Day</button>
        <button type="button" className={view === 'week' ? 'on' : ''} aria-pressed={view === 'week'} onClick={() => setView('week')}>Week</button>
      </div>
    </>
  );

  return (
    <section className="schedule-page">
      <PageBand subtitle={view === 'week' ? 'Week of' : weekdayName(date)} title={longDate(view === 'week' ? (wk < today ? today : wk) : date)} actions={actions}>
        <div className="band-tools">
          <div className="date-nav">
            <button type="button" className="icon-btn" aria-label={view === 'week' ? 'Previous week' : 'Previous day'} onClick={() => setDate(shiftDate(date, -step))} disabled={date <= today}>‹</button>
            <input type="date" aria-label="Date" value={date} min={today} max={shiftDate(today, 90)} onChange={(e) => e.target.value && setDate(e.target.value)} />
            <button type="button" className="icon-btn" aria-label={view === 'week' ? 'Next week' : 'Next day'} onClick={() => setDate(shiftDate(date, step))}>›</button>
          </div>
          <div className="quick">
            {quick.map(([label, d]) => (
              <button key={label} type="button" className={d === date ? 'chip-btn on' : 'chip-btn'} onClick={() => setDate(d)}>{label}</button>
            ))}
          </div>
        </div>
        {view === 'day' && data && (
          <ul className="room-status" aria-label={data.date === today ? 'Rooms right now' : 'Rooms on this day'}>
            {data.rooms.map((room) => {
              const s = roomStatus(data, room, me);
              return (
                <li key={room.id} className={`rs rs-${s.state}`}>
                  <span className="rs-dot" aria-hidden="true" />
                  <span className="rs-room">{room.name}</span>
                  <span className="rs-text">{s.text}{s.who ? `, ${s.who}` : ''}</span>
                </li>
              );
            })}
          </ul>
        )}
      </PageBand>

      <div className="page">
        {view === 'day' && data && data.closed && (
          <p className="notice warn-notice">
            {data.closed}. Rooms can't be booked on this day.{' '}
            <button type="button" className="link" onClick={() => setDate(shiftDate(date, 1))}>Show the next day</button>
          </p>
        )}
        {dayOver && view === 'day' && (
          <p className="notice">
            Booking hours for today are over.{' '}
            <button type="button" className="link" onClick={() => setDate(shiftDate(today, 1))}>Book for tomorrow</button>
          </p>
        )}

        {view === 'week' && (
          <WeekView me={me} from={wk < today ? today : wk} refreshKey={refreshKey} onPickDay={(d) => { setDate(d); setView('day'); }} />
        )}
        {view === 'day' && error && <p className="error">{error}</p>}
        {view === 'day' && !data && !error && <p className="muted">Loading rooms…</p>}
        {view === 'day' && data && (
          <>
            <Grid
              data={data}
              me={me}
              onFree={(room, start) => setDraft({ room, start, date })}
              onBooking={setViewing}
            />
            <div className="legend">
              <span><i className="sw free" /> Free: tap to book</span>
              <span><i className="sw mine" /> Your meetings</span>
              <span><i className="sw busy" /> Booked by others</span>
              <span><i className="sw past" /> Past or closed</span>
              <span className="tz">All times are IST</span>
            </div>
          </>
        )}
      </div>

      {draft && (
        <BookFlow
          me={me}
          users={users}
          initial={{ ...draft, data }}
          onClose={() => setDraft(null)}
          onBooked={(message) => {
            setDraft(null);
            setToast(message || 'Room booked. Everyone is notified on Cliq and by email.');
            setRefreshKey((k) => k + 1);
            load();
          }}
        />
      )}

      {viewing && data && (
        <MeetingSheet
          booking={viewing}
          me={me}
          users={users}
          onClose={() => setViewing(null)}
          onChanged={(message) => {
            setViewing(null);
            if (message) setToast(message);
            setRefreshKey((k) => k + 1);
            load();
          }}
        />
      )}

      {toast && <div className="toast" role="status">{toast}</div>}
    </section>
  );
}
