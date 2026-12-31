// Pure helpers for the three-step booking flow (who & how long → when → details).
const toMin = (hhmm) => Number(String(hhmm).slice(0, 2)) * 60 + Number(String(hhmm).slice(3, 5));
const pad = (n) => String(n).padStart(2, '0');
const hhmm = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;

/** Meeting lengths offered as chips: 15, 30, 45 min, 1 h, 1½ h, 2 h — within the booking limits. */
export function lengthChoices(min, max) {
  return [15, 30, 45, 60, 90, 120].filter((d) => d >= min && d <= max);
}

/** Start times (HH:MM) when a room is free for the whole meeting on data.date (an /availability answer). */
export function freeStartsFor(data, roomId, duration) {
  if (data.closed || (data.now && data.date < data.now.date)) return [];
  const slot = data.slot_minutes;
  const open = toMin(data.office_start);
  const close = toMin(data.office_end);
  const from = data.now && data.date === data.now.date ? Math.max(open, Math.floor(data.now.minutes / slot) * slot) : open;
  const busy = data.bookings.filter((b) => String(b.room_id) === String(roomId)).map((b) => [toMin(b.start), toMin(b.end)]);
  const out = [];
  for (let m = from; m + duration <= close; m += slot) {
    if (!busy.some(([s, e]) => s < m + duration && e > m)) out.push(hhmm(m));
  }
  return out;
}

/** "Meeting with Sara", "… with Sara and Amit", "… with Sara, Amit and Ravi", "… with Sara, Amit and 2 more". */
export function suggestedTitle(emails, users) {
  if (!emails.length) return '';
  const first = (e) => String((users.find((u) => u.email === e) || {}).name || e.split('@')[0]).split(/\s+/)[0];
  const names = emails.map(first);
  if (names.length === 1) return `Meeting with ${names[0]}`;
  if (names.length <= 3) return `Meeting with ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `Meeting with ${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
}

/** Drops suggested times that are already over (a meeting running now in its first slot stays). */
export function upcomingOnly(list, now) {
  const stamp = `${now.date} ${hhmm(now.minutes)}`;
  return list.filter((s) => `${s.date} ${s.end}` > stamp);
}

/** Active rooms big enough for `people` (you included). */
export function roomsFor(rooms, people) {
  return rooms.filter((r) => r.is_active !== false && r.max_people >= people);
}

// One-tap purposes for step 3; the text stays editable.
export const PURPOSE_CHOICES = ['Team sync', 'Client call', 'Interview', 'Review', 'Training', 'Other'];

// The title shown in step 3: what the person typed, else the people suggestion, else a quick-picked purpose.
export function titleFor({
  touched, typed, suggested, chip,
}) {
  if (touched) return typed;
  return suggested || (chip && chip !== 'Other' ? chip : '');
}

// Step 2 note: a room is free earlier than the first time that suits everyone → say why.
export function whyLater(best, data, rooms, duration) {
  if (!best || !best.length || !data) return '';
  const earliest = rooms.map((r) => freeStartsFor(data, r.id, duration)[0]).filter(Boolean).sort()[0];
  if (!earliest || earliest >= best[0].start) return '';
  return `A room is free from ${earliest}, but you or someone invited is busy until ${best[0].start}.`;
}
