import React from 'react';
import { ribbon, startAtFraction } from '../ribbon.js';

/**
 * A room's day as one strip (08:00–20:00 style): past time hatched, my bookings teal, others graphite,
 * free time white, and the now-marker (the dot from the "i" in the logo). Tapping a booking opens it.
 */
export default function Ribbon({
  data, room, me, onBooking, onFree,
}) {
  const r = ribbon(data, room.id, me);
  const label = `${room.name}, ${data.office_start}–${data.office_end}: ${r.blocks.length
    ? r.blocks.map((b) => `${b.start}–${b.end} ${b.mine ? 'your meeting' : 'booked'}`).join(', ')
    : 'nothing booked'}`;
  return (
    <div className="ribbon">
      <div
        className={`track${onFree ? ' track-free-click' : ''}`}
        role="group"
        aria-label={label}
        onClick={onFree ? (e) => {
          if (e.target.closest('button')) return; // a booking opens itself
          const box = e.currentTarget.getBoundingClientRect();
          const start = startAtFraction(data, room.id, (e.clientX - box.left) / box.width);
          if (start) onFree(start);
        } : undefined}
      >
        <div className="track-past" style={{ width: `${r.past}%` }} aria-hidden="true" />
        {r.ticks.slice(1, -1).map((t) => <div key={t.label} className="track-hr" style={{ left: `${t.at}%` }} aria-hidden="true" />)}
        {r.blocks.map((b) => (
          <button
            key={b.id}
            type="button"
            className={`blk${b.mine ? ' mine' : ''}${b.past ? ' was' : ''}`}
            style={{ left: `${b.left}%`, width: `${b.width}%` }}
            title={`${b.title}, ${b.start}–${b.end}`}
            aria-label={`${b.title}, ${b.start}–${b.end}${b.mine ? ', your meeting' : ''}`}
            onClick={() => onBooking && onBooking(b.booking)}
          >
            <span>{b.past ? '' : b.title}</span>
          </button>
        ))}
      </div>
      {r.now !== null && <div className="now-mark" style={{ left: `${r.now}%` }} aria-hidden="true" />}
      <div className="scale" aria-hidden="true">
        {r.ticks.map((t, i) => (
          <span key={t.label} className={i % 2 ? 'scale-odd' : ''} style={{ left: `${t.at}%` }}>{t.label}</span>
        ))}
      </div>
    </div>
  );
}
