import { toMin } from './time.js';

// Free minutes in one room on one day: office time not booked and not already over.
export function freeMinutes(day, bookings, date, now) {
  const open = toMin(day.office_start);
  const close = toMin(day.office_end);
  if (now && date < now.date) return 0;
  const from = now && date === now.date ? Math.min(close, Math.max(open, now.minutes)) : open;
  const booked = bookings.reduce((sum, b) => sum + Math.max(0, Math.min(close, toMin(b.end)) - Math.max(from, toMin(b.start))), 0);
  return Math.max(0, close - from - booked);
}

// "Free 6 h 15", "Free 45 min", "Full", or "Free all day" when nothing is booked (allDay = the day's open minutes).
export function freeText(min, allDay = 660) {
  if (min <= 0) return 'Full';
  if (min >= allDay) return 'Free all day';
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (!h) return `Free ${m} min`;
  return `Free ${h} h${m ? ` ${m}` : ''}`;
}
