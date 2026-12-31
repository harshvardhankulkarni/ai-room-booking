import { toMin } from './time.js';

// What each room is doing: right now (today) or across the day (other dates).
export function roomStatus(data, room, me) {
  const items = data.bookings.filter((b) => String(b.room_id) === String(room.id)).sort((a, b) => a.start.localeCompare(b.start));
  const open = toMin(data.office_end) - toMin(data.office_start);
  if (data.closed) return { state: 'closed', text: 'Closed' };
  if (data.date !== data.now.date) {
    const used = items.reduce((s, b) => s + (toMin(b.end) - toMin(b.start)), 0);
    if (!items.length) return { state: 'free', text: 'Free all day' };
    const free = Math.max(0, open - used);
    return { state: 'free', text: `${items.length} ${items.length === 1 ? 'booking' : 'bookings'}, ${Math.floor(free / 60)} h ${free % 60 ? `${free % 60} min ` : ''}free` };
  }
  const now = data.now.minutes;
  if (now >= toMin(data.office_end)) return { state: 'closed', text: 'Closed for today' };
  const current = items.find((b) => toMin(b.start) <= now && toMin(b.end) > now);
  if (current) {
    const mine = Boolean(me) && (current.organizer_email === me.email || (current.participants || []).some((p) => p.email === me.email));
    if (mine) return { state: 'mine', text: `Your meeting until ${current.end}` };
    return { state: 'busy', text: `In use until ${current.end}`, who: current.organizer_name };
  }
  const next = items.find((b) => toMin(b.start) > now);
  return { state: 'free', text: next ? `Free until ${next.start}` : 'Free for the rest of the day' };
}
