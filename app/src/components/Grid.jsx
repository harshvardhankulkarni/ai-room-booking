import React, { useEffect, useRef, useState } from 'react';
import { toMin, fromMin, firstOpenMinute } from '../time.js';
import { useMedia } from '../useMedia.js';

// More rooms than this on a phone: show room tabs instead of squeezing the columns.
const PHONE_ROOMS = 3;

// Day schedule, calendar style: time runs down the page, one column per room, so it fits any
// screen width without scrolling sideways. Rows are 15 minutes (bookings sit exactly); free time is
// offered as half-hour buttons (44 px tall, easy to tap); a booking is one solid block.
export default function Grid({
  data, me, onFree, onBooking,
}) {
  const slot = data.slot_minutes;
  const start = toMin(data.office_start);
  const end = toMin(data.office_end);
  const count = (end - start) / slot;
  const open = data.closed ? Infinity : firstOpenMinute(data.date, data.now, slot);
  const phone = useMedia('(max-width: 640px)');
  const [picked, setPicked] = useState(String(data.rooms[0] && data.rooms[0].id));
  const rooms = phone && data.rooms.length > PHONE_ROOMS
    ? data.rooms.filter((r) => String(r.id) === picked).concat(data.rooms.some((r) => String(r.id) === picked) ? [] : data.rooms.slice(0, 1))
    : data.rooms;

  // Today: open at the current time (half an hour back) instead of 09:00. The calendar scrolls inside
  // its own box, so the date bar above it stays in view.
  const nowRow = useRef(null);
  const box = useRef(null);
  const nowMin = data.now && data.date === data.now.date ? data.now.minutes : null;
  useEffect(() => {
    const el = box.current;
    if (nowMin === null || !nowRow.current || !el) return;
    const head = el.querySelector('.cal-room');
    const offset = nowRow.current.offsetTop - (head ? head.offsetHeight : 0);
    if (el.scrollHeight > el.clientHeight + 1) el.scrollTop = offset;
    else {
      const top = nowRow.current.getBoundingClientRect().top + window.scrollY - 140;
      if (top > 0) window.scrollTo({ top });
    }
  }, [data.date, nowMin === null]);

  const anchor = nowMin === null ? null : Math.max(start, Math.floor((nowMin - 30) / 60) * 60);
  const row = (m) => (m - start) / slot + 2; // row 1 is the room names
  const layout = { gridTemplateColumns: `var(--time-col) repeat(${rooms.length}, minmax(0, 1fr))`, gridTemplateRows: `auto repeat(${count}, var(--slot-h))` };

  return (
    <div className="cal-wrap" ref={box} tabIndex={0} role="region" aria-label="Day calendar">
      {phone && data.rooms.length > PHONE_ROOMS && (
        <div className="room-tabs" role="tablist" aria-label="Room">
          {data.rooms.map((r) => (
            <button key={r.id} type="button" role="tab" aria-selected={String(r.id) === picked} className={String(r.id) === picked ? 'pill active' : 'pill'} onClick={() => setPicked(String(r.id))}>{r.name}</button>
          ))}
        </div>
      )}
      <div className="cal" style={layout}>
        <div className="cal-corner" style={{ gridRow: 1, gridColumn: 1 }}>IST</div>
        {rooms.map((room, c) => (
          <div key={room.id} className="cal-room" style={{ gridRow: 1, gridColumn: c + 2 }}>
            <strong>{room.name}</strong>
            <small>up to {room.max_people} people</small>
          </div>
        ))}

        {Array.from({ length: count }, (_, i) => start + i * slot).filter((m) => m % 60 === 0).map((m) => (
          <div key={m} ref={m === anchor ? nowRow : null} className="cal-hour" style={{ gridRow: `${row(m)} / span ${60 / slot}`, gridColumn: 1 }}>{fromMin(m)}</div>
        ))}

        {rooms.map((room, c) => {
          const mine = data.bookings.filter((b) => String(b.room_id) === String(room.id));
          return (
            <React.Fragment key={room.id}>
              {(() => {
                const state = (m) => {
                  if (mine.some((b) => toMin(b.start) <= m && m < toMin(b.end))) return 'taken';
                  return m < open ? 'past' : 'free';
                };
                const cells = [];
                for (let m = start; m < end; m += slot) {
                  const st = state(m);
                  const hourCls = m % 60 === 0 ? ' hour' : '';
                  // Time under a booking isn't free: plain background, not a button that keyboard and
                  // screen-reader users could reach as "free" (the booking block is the control there).
                  if (st === 'taken') {
                    cells.push(<div key={m} aria-hidden="true" className={`cell taken${hourCls}`} style={{ gridRow: row(m), gridColumn: c + 2 }} />);
                    continue; // eslint-disable-line no-continue
                  }
                  // A whole free (or past) half hour is one button; a lone quarter hour stays one row.
                  const pair = m % 30 === 0 && m + slot < end && state(m + slot) === st;
                  const label = data.closed ? 'Closed' : 'Past';
                  const past = st === 'past';
                  cells.push(
                    <button
                      key={m}
                      type="button"
                      className={`cell ${past ? 'past' : 'free'}${hourCls}`}
                      style={{ gridRow: `${row(m)} / span ${pair ? 2 : 1}`, gridColumn: c + 2 }}
                      disabled={past}
                      title={past ? label : `Free · ${fromMin(m)}`}
                      aria-label={`${room.name} ${fromMin(m)} ${past ? label.toLowerCase() : 'free'}`}
                      onClick={() => onFree(room, m)}
                    >
                      <span className="cell-time" aria-hidden="true">{fromMin(m)}</span>
                    </button>,
                  );
                  if (pair) m += slot;
                }
                return cells;
              })()}
              {mine.map((b) => {
                const s = toMin(b.start);
                const span = Math.max(1, Math.floor((toMin(b.end) - s) / slot));
                const isMine = me && (b.organizer_email === me.email || b.participants.some((p) => p.email === me.email));
                return (
                  <button
                    key={b.id}
                    type="button"
                    className={`booking-block${isMine ? ' mine' : ''}${b.meeting_type === 'CLIENT' ? ' client' : ''}${span < 3 ? ' short' : ''}`}
                    style={{ gridRow: `${row(s)} / span ${span}`, gridColumn: c + 2 }}
                    title={`Allocated: ${b.organizer_name}, ${b.title} (${b.start}–${b.end}, ${b.headcount} people)${b.meeting_type === 'CLIENT' ? `\nClient: ${b.client_name}` : '\nInternal'}`}
                    onClick={() => onBooking(b)}
                  >
                    <span className="bb-title">{b.title}</span>
                    <span className="bb-meta">
                      {b.start}–{b.end}, {b.meeting_type === 'CLIENT' ? b.client_name : b.organizer_name}
                    </span>
                  </button>
                );
              })}
            </React.Fragment>
          );
        })}
        {nowMin !== null && nowMin >= start && nowMin < end && (
          <div className="cal-now" aria-hidden="true" style={{ gridRow: row(Math.floor(nowMin / slot) * slot), gridColumn: `2 / span ${rooms.length}`, '--now-frac': (nowMin % slot) / slot }} />
        )}
      </div>
    </div>
  );
}
