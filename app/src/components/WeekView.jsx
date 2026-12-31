import React, { useEffect, useState } from 'react';
import { api } from '../api.js';
import { shiftDate, toMin } from '../time.js';
import { useMedia } from '../useMedia.js';
import { ribbon } from '../ribbon.js';
import { freeMinutes, freeText } from '../weekSummary.js';

const dayHead = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', {
  weekday: 'short', day: '2-digit', month: 'short', timeZone: 'UTC',
});

// 7-day overview per room: how busy each day is, closed days, and every booking at a glance.
export default function WeekView({
  from, onPickDay, refreshKey, me,
}) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const narrow = useMedia('(max-width: 900px)');

  useEffect(() => {
    setData(null);
    api(`/availability/range?from=${from}&days=7`).then(setData).catch((e) => setError(e.message));
  }, [from, refreshKey]);

  if (error) return <p className="error">{error}</p>;
  if (!data) return <p className="muted">Loading week…</p>;
  const openMinutes = toMin(data.office_end) - toMin(data.office_start);
  const roomName = (id) => (data.rooms.find((r) => String(r.id) === String(id)) || {}).name || '';

  // Phones and narrow tablets: one block per day, bookings as rows. Never wider than the screen.
  if (narrow) {
    return (
      <ol className="week-list">
        {data.days.map((d) => {
          const items = data.bookings.filter((b) => b.date === d.date).sort((a, b) => a.start.localeCompare(b.start));
          return (
            <li key={d.date} className={d.closed ? 'closed' : ''}>
              <div className="wl-head">
                <h3>{dayHead(d.date)}</h3>
                {!d.closed && <button type="button" className="secondary" onClick={() => onPickDay(d.date)}>Open day</button>}
              </div>
              {d.closed && <p className="muted small">{d.closed}</p>}
              {!d.closed && !items.length && <p className="free-text small">Every room free all day</p>}
              {items.length > 0 && (
                <ul>
                  {items.map((b) => (
                    <li key={b.id} className={b.organizer_email === me.email || (b.participants || []).some((p) => p.email === me.email) ? 'mine' : ''}><span className="wl-time">{b.start}–{b.end}</span><span className="wl-room">{roomName(b.room_id)}</span><span className="wl-title">{b.title}</span></li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ol>
    );
  }

  return (
    <div className="week-wrap">
      <table className="week">
        <thead>
          <tr>
            <th aria-label="Room" />
            {data.days.map((d) => (
              <th key={d.date} className={d.closed ? 'closed' : ''}>
                <button type="button" className="link" onClick={() => onPickDay(d.date)}>{dayHead(d.date)}</button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.rooms.map((room) => (
            <tr key={room.id}>
              <th scope="row">{room.name}</th>
              {data.days.map((d) => {
                const items = data.bookings
                  .filter((b) => String(b.room_id) === String(room.id) && b.date === d.date)
                  .sort((a, b) => a.start.localeCompare(b.start));
                const free = freeMinutes(data, items, d.date, data.now);
                const summary = freeText(free, openMinutes);
                if (d.closed) return <td key={d.date} className="closed"><span className="muted small">{d.closed}</span></td>;
                return (
                  <td key={d.date}>
                    <button type="button" className="week-cell" onClick={() => onPickDay(d.date)} title={`${summary}: open the day to book`} aria-label={`${room.name}, ${dayHead(d.date)}: ${items.length} booked, ${summary.toLowerCase()}. Open the day`}>
                      <MiniRibbon data={data} day={d} room={room} me={me} />
                      <span className={`${items.length ? '' : 'free-text '}small week-sum`}>{summary}</span>
                      <span className="week-open" aria-hidden="true">Open day ›</span>
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// One room's day as a small strip (the same day ribbon as Home, without labels).
function MiniRibbon({
  data, day, room, me,
}) {
  const r = ribbon({
    date: day.date, now: data.now, office_start: data.office_start, office_end: data.office_end, closed: day.closed, bookings: data.bookings.filter((b) => b.date === day.date),
  }, room.id, me);
  return (
    <span className="mini-track" aria-hidden="true">
      <i className="mini-past" style={{ width: `${r.past}%` }} />
      {r.blocks.map((b) => <i key={b.id} className={`mini-blk${b.mine ? ' mine' : ''}`} style={{ left: `${b.left}%`, width: `${b.width}%` }} />)}
    </span>
  );
}

export const weekStart = (date) => shiftDate(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
