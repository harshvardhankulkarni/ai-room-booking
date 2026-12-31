// The day ribbon: one room's office day as a strip. Positions are percentages of office hours.
// blocks: the room's bookings (mine = I organise or take part); past: hatched share; now: marker
// position (null on other days); ticks: hour labels every two hours plus closing time.
const toMin = (hhmm) => Number(String(hhmm).slice(0, 2)) * 60 + Number(String(hhmm).slice(3, 5));
const pad = (n) => String(n).padStart(2, '0');
const clamp = (v) => Math.min(100, Math.max(0, v));
const round = (v) => Math.round(v * 100) / 100;

export function ribbon(data, roomId, me) {
  const open = toMin(data.office_start);
  const close = toMin(data.office_end);
  const pct = (m) => round(clamp(((m - open) / (close - open)) * 100));
  const today = data.now && data.now.date === data.date;
  const nowMin = today ? data.now.minutes : null;
  let past = 0;
  if (data.closed || (data.now && data.date < data.now.date)) past = 100;
  else if (today) past = pct(nowMin);

  const blocks = data.bookings
    .filter((b) => String(b.room_id) === String(roomId))
    .sort((a, b) => a.start.localeCompare(b.start))
    .map((b) => ({
      id: b.id,
      title: b.title,
      start: b.start,
      end: b.end,
      left: pct(toMin(b.start)),
      width: round(pct(toMin(b.end)) - pct(toMin(b.start))),
      mine: Boolean(me) && (b.organizer_email === me.email || (b.participants || []).some((p) => p.email === me.email)),
      past: past === 100 || (nowMin !== null && toMin(b.end) <= nowMin),
      booking: b,
    }));

  const ticks = [];
  for (let m = open; close - m >= 90; m += 120) ticks.push({ label: `${pad(Math.floor(m / 60))}:${pad(m % 60)}`, at: pct(m) });
  ticks.push({ label: data.office_end, at: 100 });

  return {
    blocks, past, now: today ? pct(nowMin) : null, ticks,
  };
}

// A click at `frac` (0–1 along the strip) on a room's free time → the slot start (HH:MM) to book from, or null
// when that spot is closed, over, or booked.
export function startAtFraction(data, roomId, frac) {
  if (data.closed || (data.now && data.date < data.now.date)) return null;
  const open = toMin(data.office_start);
  const close = toMin(data.office_end);
  const slot = data.slot_minutes || 15;
  const need = data.min_duration || 15;
  const f = Math.min(1, Math.max(0, frac));
  const m = open + Math.floor((f * (close - open)) / slot) * slot;
  if (m + need > close) return null;
  if (data.now && data.date === data.now.date && m + slot <= data.now.minutes) return null;
  const taken = data.bookings.some((b) => String(b.room_id) === String(roomId) && toMin(b.start) < m + need && toMin(b.end) > m);
  return taken ? null : `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
}
