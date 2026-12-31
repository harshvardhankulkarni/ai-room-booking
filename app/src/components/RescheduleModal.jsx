import React, { useEffect, useMemo, useState } from 'react';
import Modal from './Modal.jsx';
import { api } from '../api.js';
import {
  toMin, fromMin, durationLabel, todayIST, shiftDate,
} from '../time.js';
import { roomSchedule, nextFreeStart } from '../slots.js';

// Move a meeting to another time/room. The meeting's own current slot counts as free.
export default function RescheduleModal({ booking, onClose, onDone }) {
  const [date, setDate] = useState(booking.date);
  const [data, setData] = useState(null);
  const [roomId, setRoomId] = useState(String(booking.room_id));
  const [start, setStart] = useState(toMin(booking.start));
  const [duration, setDuration] = useState(booking.duration_minutes);
  const [error, setError] = useState('');
  const [suggestions, setSuggestions] = useState([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setData(null);
    api(`/availability?date=${date}`)
      .then((d) => setData({ ...d, bookings: d.bookings.filter((b) => String(b.id) !== String(booking.id)) }))
      .catch((e) => setError(e.message));
  }, [date, booking.id]);

  const schedule = useMemo(() => (data ? roomSchedule(data, roomId) : null), [data, roomId]);

  useEffect(() => {
    if (!schedule || schedule.freeStarts.includes(start)) return;
    const next = nextFreeStart(schedule, start);
    if (next !== null) setStart(next);
  }, [schedule]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!data || !schedule) return <Modal title="Reschedule" onClose={onClose} variant="drawer"><p className="muted">{error || 'Loading…'}</p></Modal>;

  const durations = [];
  for (let d = data.min_duration; d <= data.max_duration; d += data.slot_minutes) {
    if (start + d <= schedule.nextBusyAfter(start)) durations.push(d);
  }
  const dur = durations.includes(duration) ? duration : durations[durations.length - 1];
  const fits = data.rooms.filter((r) => r.max_people >= booking.headcount);

  async function save() {
    setBusy(true);
    setError('');
    setSuggestions([]);
    try {
      await api(`/bookings/${booking.id}`, {
        method: 'PATCH', body: { date, room_id: roomId, start: fromMin(start), duration_minutes: dur },
      });
      onDone(`"${booking.title}" moved. Everyone is notified.`);
    } catch (e) {
      setError(e.message);
      setSuggestions((e.data && e.data.suggestions) || []);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={`Reschedule: ${booking.title}`} onClose={onClose} variant="drawer">
      <div className="form">
        <p className="muted small">Now: {booking.room_name}, {booking.date} {booking.start}–{booking.end}. Your current slot is kept until the move succeeds.</p>
        <label>Date<input type="date" value={date} min={todayIST()} max={shiftDate(todayIST(), 90)} onChange={(e) => e.target.value && setDate(e.target.value)} /></label>
        <label>
          Room
          <select value={roomId} onChange={(e) => setRoomId(e.target.value)}>
            {fits.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </label>
        {data.closed && <p className="warn">{data.closed}. Pick another date.</p>}
        {!data.closed && (
          <>
            <div className="free-windows">
              <span className="muted small">Free:</span>
              {schedule.windows.map((w) => (
                <button key={w.from} type="button" className={start >= w.from && start < w.to ? 'pill active' : 'pill'} onClick={() => setStart(w.from)}>
                  {fromMin(w.from)}–{fromMin(w.to)}
                </button>
              ))}
              {!schedule.windows.length && <span className="small">No free time in this room on this day.</span>}
            </div>
            <div className="row">
              <label>
                Start
                <select value={start} onChange={(e) => setStart(Number(e.target.value))}>
                  {schedule.starts.map((x) => (
                    <option key={x.m} value={x.m} disabled={!x.free}>{fromMin(x.m)}{x.booking ? ` · booked (${x.booking.organizer_name})` : ''}</option>
                  ))}
                </select>
              </label>
              <label>
                Duration
                <select value={dur || ''} onChange={(e) => setDuration(Number(e.target.value))}>
                  {durations.map((d) => <option key={d} value={d}>{durationLabel(d)}</option>)}
                </select>
              </label>
            </div>
          </>
        )}
        {error && <p className="error">{error}</p>}
        {suggestions.length > 0 && (
          <div className="suggest">
            <span className="small"><b>Next best options:</b></span>
            <div className="free-windows">
              {suggestions.map((s) => (
                <button key={`${s.room_id}${s.date}${s.start}`} type="button" className="pill" onClick={() => { setDate(s.date); setRoomId(String(s.room_id)); setStart(toMin(s.start)); setError(''); setSuggestions([]); }}>
                  {s.room_name} · {s.start}–{s.end} <span className="muted">({s.label})</span>
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="actions">
          <button type="button" className="secondary" onClick={onClose}>Cancel</button>
          <button type="button" className="primary" disabled={busy || data.closed || !dur || !schedule.freeStarts.includes(start)} onClick={save}>
            {busy ? 'Moving…' : 'Move meeting'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
