import { toMin, firstOpenMinute } from './time.js';

/**
 * Free/busy picture of one room for the day in `data` (an /availability response).
 *  - starts: every slot start from now/office start, with `free` and the booking holding it
 *  - freeStarts: starts where at least the minimum duration fits before the next booking
 *  - windows: continuous free periods [{ from, to }] long enough for a meeting
 */
export function roomSchedule(data, roomId) {
  const slot = data.slot_minutes;
  const officeStart = toMin(data.office_start);
  const officeEnd = toMin(data.office_end);
  if (data.closed) {
    return {
      starts: [], freeStarts: [], windows: [], nextBusyAfter: () => officeEnd,
    };
  }
  const firstOpen = firstOpenMinute(data.date, data.now, slot);
  const open = Math.max(officeStart, firstOpen);
  const busy = data.bookings
    .filter((b) => String(b.room_id) === String(roomId))
    .map((b) => ({ s: toMin(b.start), e: toMin(b.end), b }))
    .sort((x, y) => x.s - y.s);
  const holder = (m) => busy.find((x) => x.s <= m && x.e > m);
  const nextBusyAfter = (m) => Math.min(officeEnd, ...busy.filter((x) => x.s >= m).map((x) => x.s));

  const starts = [];
  for (let m = officeStart; m + data.min_duration <= officeEnd; m += slot) {
    if (m < open) continue;
    const h = holder(m);
    starts.push({ m, free: !h && m + data.min_duration <= nextBusyAfter(m), booking: h && h.b });
  }
  const freeStarts = starts.filter((x) => x.free).map((x) => x.m);

  // Consecutive free starts form one window, which ends where the next booking (or the day) starts.
  const windows = [];
  for (const m of freeStarts) {
    const last = windows[windows.length - 1];
    if (last && m === last.lastStart + slot) last.lastStart = m;
    else windows.push({ from: m, lastStart: m, to: nextBusyAfter(m) });
  }

  return { starts, freeStarts, windows, nextBusyAfter };
}

// First free start at or after `preferred`; otherwise the earliest free start; null if fully booked.
export function nextFreeStart(schedule, preferred) {
  const later = schedule.freeStarts.find((m) => m >= preferred);
  if (later !== undefined) return later;
  return schedule.freeStarts.length ? schedule.freeStarts[0] : null;
}

// "Find a room": rooms big enough for `people` that are free for the whole meeting. A room that is
// busy at the asked time offers its next start where the meeting fits (exact: false) instead.
export function findRooms(data, { start, duration, people }) {
  if (data.closed) return [];
  const officeEnd = toMin(data.office_end);
  const found = [];
  for (const room of data.rooms) {
    if (room.max_people < people) continue;
    const schedule = roomSchedule(data, room.id);
    const fits = (m) => m + duration <= officeEnd && m + duration <= schedule.nextBusyAfter(m) && schedule.starts.some((x) => x.m === m && !x.booking);
    if (fits(start)) found.push({ room, start, exact: true });
    else {
      const later = schedule.starts.find((x) => x.m > start && fits(x.m));
      if (later) found.push({ room, start: later.m, exact: false });
    }
  }
  return found.sort((a, b) => (b.exact - a.exact) || (a.start - b.start));
}
