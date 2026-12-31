// Demo mode (npm run dev:mock): fakes /server/booking_api in the browser so the UI can be tried
// without Catalyst. Simplified rules; the real ones live in functions/booking_api. Never in production builds.
const pad = (n) => String(n).padStart(2, '0');
const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const fromMin = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
const nowIST = () => {
  const iso = new Date(Date.now() + 330 * 60000).toISOString();
  return { date: iso.slice(0, 10), minutes: Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16)), stamp: iso.slice(0, 16).replace('T', ' ') };
};
const shift = (date, d) => { const x = new Date(`${date}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + d); return x.toISOString().slice(0, 10); };
const weekday = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();

const DEMO_PEOPLE = {
  'alex@example.com': { name: 'Alex Morgan', isAdmin: true },
  'ravi@example.com': { name: 'Ravi Kumar', isAdmin: false },
};
// Signed-in demo user (Sign in page). Signed out = /me answers 401, like the real API.
const demoEmail = sessionStorage.getItem('demo_user');
const signedIn = Boolean(demoEmail && DEMO_PEOPLE[demoEmail]);
const me = {
  email: signedIn ? demoEmail : 'alex@example.com', name: (DEMO_PEOPLE[demoEmail] || DEMO_PEOPLE['alex@example.com']).name, zuid: '1', isAdmin: signedIn ? DEMO_PEOPLE[demoEmail].isAdmin : true, via: 'web',
};
const users = [
  ['alex@example.com', 'Alex Morgan', 'Engineering'], ['ravi@example.com', 'Ravi Kumar', 'Sales'], ['priya@example.com', 'Priya Shah', 'Sales'],
  ['neha@example.com', 'Neha Patil', 'HR'], ['amit@example.com', 'Amit Joshi', 'Engineering'], ['sara@example.com', 'Sara Khan', 'Finance'],
  ['vikram@example.com', 'Vikram Rao', 'Sales'], ['meera@example.com', 'Meera Nair', 'Operations'], ['rohit@example.com', 'Rohit Desai', 'Engineering'],
  ['anita@example.com', 'Anita Gupta', 'Marketing'], ['kiran@example.com', 'Kiran Rao', 'Support'], ['dev@example.com', 'Dev Malhotra', 'Sales'],
].map(([email, name, department]) => ({ email, name, department }));
const nameOf = (e) => (users.find((u) => u.email === e) || {}).name || e;
const crmAccounts = [
  ['5001', 'Northwind Motors', 'Pune'], ['5002', 'Contoso', 'Bengaluru'], ['5003', 'Fabrikam & Sons', 'Mumbai'],
  ['5004', 'Globex India', 'Mumbai'], ['5005', 'Initech India', 'Bengaluru'], ['5006', 'Umbrella Works', 'Mumbai'],
].map(([id, name, city]) => ({ id, name, city }));

const today = nowIST().date;
// n-th working day from today (skips weekends), so demo data never lands on a closed day.
const workday = (n) => { let d = today; let k = 0; while (k < n) { d = shift(d, 1); if (![0, 6].includes(weekday(d))) k += 1; } return d; };

const state = {
  seq: 100,
  rooms: [
    { id: '1', name: 'Meeting Room', location: 'Main office', floor: '1', max_people: 10, amenities: 'TV, VC, Whiteboard', is_active: true },
    { id: '2', name: 'Sales Cabin', location: 'Main office', floor: '1', max_people: 6, amenities: 'TV', is_active: true },
  ],
  bookings: [],
  holidays: [{ id: 'h1', date: workday(6), name: 'Company Foundation Day' }],
  limits: { max_hours_per_week: 0, max_future_bookings: 0 },
  audit: [],
};
const nextId = () => { state.seq += 1; return String(state.seq); };
const log = (action, bookingId, details = {}) => state.audit.unshift({
  id: nextId(), at: `${nowIST().stamp}:00`, action, booking_id: bookingId || '', actor: me.email, via: 'web', details,
});

function add(date, roomId, start, dur, title, organizer, co, type, client, purpose, extra = {}) {
  const b = {
    id: nextId(), room_id: roomId, date, start, end: fromMin(toMin(start) + dur), duration_minutes: dur, title,
    meeting_type: type, client_name: client, purpose, organizer_email: organizer, organizer_name: nameOf(organizer),
    status: 'CONFIRMED', cancel_reason: '', checked_in: true, series_id: '', is_hybrid: false, meeting_link: '', crm_account_id: '',
    participants: [...new Set([organizer, ...co])].map((e, i) => ({
      email: e, name: nameOf(e), role: i ? 'CO_PARTNER' : 'ORGANIZER', response: i && extra.invited ? 'INVITED' : 'ACCEPTED', left_at: '',
    })),
    ...extra,
  };
  state.bookings.push(b);
  return b;
}
// Sample meetings always belong to the same people, whoever signs in first.
const SEED_OWNER = 'alex@example.com';
const slotNow = Math.floor(nowIST().minutes / 15) * 15;
const inOffice = (m) => m >= 540 && m + 15 <= 1200 && ![0, 6].includes(weekday(today));
// Meetings around "now" so every flow can be tried: in progress (extend / end), starting soon (yes / no), etc.
if (inOffice(slotNow - 30)) add(today, '1', fromMin(slotNow - 30), 45, 'Design review (yours, running)', SEED_OWNER, ['amit@example.com'], 'INTERNAL', '', 'Review new dashboard');
if (inOffice(slotNow + 15)) add(today, '2', fromMin(slotNow + 15), 30, 'Vendor call (yours, starts soon)', SEED_OWNER, ['sara@example.com'], 'CLIENT', 'Globex India', 'Quarterly supply review', { checked_in: false, crm_account_id: '5004' });
if (inOffice(slotNow + 60)) add(today, '1', fromMin(slotNow + 60), 60, 'Pricing discussion', 'ravi@example.com', ['priya@example.com', 'vikram@example.com'], 'CLIENT', 'Northwind Motors', 'Annual contract pricing');
add(workday(1), '1', '10:00', 60, 'Hiring panel', SEED_OWNER, ['neha@example.com'], 'INTERNAL', '', 'Interview for backend role', { is_hybrid: true, meeting_link: 'https://meeting.zoho.in/demo-join' });
add(workday(1), '2', '11:00', 90, 'Product demo', 'dev@example.com', ['ravi@example.com', SEED_OWNER], 'CLIENT', 'Contoso', 'Demo of the new release', { invited: true });
const series = `S${Date.now().toString(36)}`;
for (let w = 0; w < 4; w += 1) add(shift(workday(2), w * 7), '1', '09:00', 30, 'Weekly sales sync', SEED_OWNER, ['ravi@example.com', 'priya@example.com'], 'INTERNAL', '', 'Pipeline review', { series_id: series });
add(workday(5), '1', '15:00', 120, 'Quarterly review', 'neha@example.com', ['sara@example.com', 'meera@example.com', SEED_OWNER], 'INTERNAL', '', 'Q3 HR & finance review');
for (let d = 1; d <= 12; d += 1) {
  add(shift(today, -d), d % 2 ? '1' : '2', d % 3 ? '10:00' : '15:00', 30 + (d % 4) * 15, 'Past meeting', users[d % users.length].email,
    [users[(d + 3) % users.length].email, SEED_OWNER], d % 3 ? 'INTERNAL' : 'CLIENT', d % 3 ? '' : ['Northwind Motors', 'Contoso', 'Fabrikam & Sons'][d % 3], 'Weekly sync');
}
add(shift(today, -2), '2', '12:00', 30, 'Cancelled sync', SEED_OWNER, [], 'INTERNAL', '', 'Planning', { status: 'CANCELLED', cancel_reason: 'CANCELLED_BY_USER' });
add(shift(today, -3), '1', '16:00', 60, 'No-show booking', SEED_OWNER, [], 'INTERNAL', '', 'Planning', { status: 'RELEASED', cancel_reason: 'NOT_CONFIRMED' });

const closedReason = (date) => {
  const h = state.holidays.find((x) => x.date === date);
  if (h) return `Holiday: ${h.name}`;
  if (weekday(date) === 0) return 'Office closed (weekend)';
  // No working Saturdays.
  if (weekday(date) === 6) return 'Office closed (non-working Saturday)';
  return null;
};
const active = () => state.bookings.filter((b) => b.status === 'CONFIRMED');
function personBusy(b, email, s, e) {
  const p = b.participants.find((x) => x.email === email);
  if (!p) return false;
  const until = p.left_at ? Math.floor(toMin(p.left_at) / 15) * 15 : toMin(b.end);
  return toMin(b.start) < e && until > s;
}

// Demo version of the server's "next best slot" engine.
function suggest(body, people, excludeId = '') {
  const dur = Number(body.duration_minutes); const pref = toMin(body.start); const out = [];
  const free = (roomId, date, s) => !active().some((b) => b.id !== excludeId && b.date === date && toMin(b.start) < s + dur && toMin(b.end) > s
    && (b.room_id === roomId || b.participants.some((p) => people.includes(p.email))));
  const room = state.rooms.find((r) => r.id === String(body.room_id)) || state.rooms[0];
  const add1 = (r, date, s, label) => out.push({ room_id: r.id, room_name: r.name, date, start: fromMin(s), end: fromMin(s + dur), label });
  if (!closedReason(body.date)) {
    for (let s = pref + 15; s + dur <= 1200; s += 15) if (free(room.id, body.date, s)) { add1(room, body.date, s, `${s - pref} min later`); break; }
    state.rooms.filter((r) => r.id !== room.id && r.is_active && r.max_people >= people.length).forEach((r) => { if (free(r.id, body.date, pref)) add1(r, body.date, pref, `${r.name}, same time`); });
    for (let s = pref - 15; s >= 540; s -= 15) if (free(room.id, body.date, s)) { add1(room, body.date, s, `${pref - s} min earlier`); break; }
  }
  let d = body.date;
  for (let i = 0; i < 10 && out.length < 3; i += 1) {
    d = shift(d, 1);
    if (!closedReason(d) && free(room.id, d, pref)) add1(room, d, pref, 'next day, same time');
  }
  return out.slice(0, 3);
}

// Demo data lives in localStorage so it survives sign-out/sign-in and is shared by every tab,
// like the real database: what one person books, everyone else sees as taken.
const STORE = 'rb_demo_state_v1';
const loadState = () => {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) || 'null');
    if (saved && saved.rooms) Object.assign(state, saved);
  } catch (e) { /* keep in-memory seed */ }
};
const saveState = () => {
  try { localStorage.setItem(STORE, JSON.stringify(state)); } catch (e) { /* storage full or blocked */ }
};
if (localStorage.getItem(STORE)) loadState(); else saveState();
export const resetDemoData = () => { localStorage.removeItem(STORE); };

// Same answer shape as the server's GET /availability/check.
function checkSlot(q) {
  const room = state.rooms.find((r) => r.id === String(q.room_id));
  const people = [me.email, ...String(q.participants || '').split(',').filter(Boolean)];
  // No room/time given ("when can we meet?"): like the server, just the free options that day,
  // in every room that fits, for the room AND the people, from now (today) or opening time.
  if (!q.start) {
    const dur = Number(q.duration_minutes);
    const t = nowIST();
    const from = q.date === t.date ? Math.floor(t.minutes / 15) * 15 : 540;
    const free = (r, s) => !active().some((b) => b.date === q.date && toMin(b.start) < s + dur && toMin(b.end) > s
      && (b.room_id === r.id || b.participants.some((p) => people.includes(p.email))));
    const out = [];
    if (!closedReason(q.date)) {
      for (let s = Math.max(540, from); s + dur <= 1200 && out.length < Number(q.limit || 3); s += 15) {
        const r = state.rooms.find((x) => x.is_active && x.max_people >= people.length && free(x, s));
        if (r) out.push({ room_id: r.id, room_name: r.name, date: q.date, start: fromMin(s), end: fromMin(s + dur), label: '' });
      }
    }
    return { available: false, conflict: null, suggestions: out };
  }
  const s = toMin(q.start); const e = s + Number(q.duration_minutes);
  const result = (conflict) => ({ available: !conflict, conflict, suggestions: conflict ? suggest({ ...q, duration_minutes: Number(q.duration_minutes) }, people) : [] });
  const closed = closedReason(q.date);
  if (closed) return result({ type: 'closed', message: closed });
  if (!room) return result({ type: 'room', message: 'Room not found' });
  if (room.max_people < people.length) return result({ type: 'capacity', message: `${room.name} fits at most ${room.max_people} people` });
  const overlapping = (b) => b.date === q.date && toMin(b.start) < e && toMin(b.end) > s;
  const holder = active().find((b) => overlapping(b) && b.room_id === room.id);
  if (holder) return result({ type: 'room', message: `${room.name} is booked ${holder.start}–${holder.end} IST by ${holder.organizer_name} ("${holder.title}")` });
  for (const email of people) {
    const busy = active().find((b) => b.date === q.date && personBusy(b, email, s, e));
    if (busy) {
      return result({
        type: 'person',
        message: email === me.email ? `You already have "${busy.title}" ${busy.start}–${busy.end} IST` : `${nameOf(email)} is in "${busy.title}" ${busy.start}–${busy.end} IST`,
      });
    }
  }
  return result(null);
}

const roomName = (id) => (state.rooms.find((r) => r.id === String(id)) || {}).name;
const view = (b) => ({ ...b, room_name: roomName(b.room_id), headcount: b.participants.length });
const fail = (status, error, extra = {}) => ({ status, body: { error, ...extra } });

function tryBook(body, extra = {}) {
  const closed = closedReason(body.date);
  if (closed) return fail(400, `Can't book on ${body.date}. ${closed}.`);
  if (!body.purpose || !body.meeting_type || (body.meeting_type === 'CLIENT' && !body.client_name)) return fail(400, 'Purpose and meeting type are required');
  if (body.online_mode === 'EXISTING' && !/^https:\/\/\S+$/i.test(body.meeting_link || '')) return fail(400, 'Paste the full meeting link, starting with https://');
  const room = state.rooms.find((r) => r.id === String(body.room_id));
  const people = [...new Set(body.participants || [])].filter((e) => e !== me.email);
  if (people.length + 1 > room.max_people) return fail(400, `A booking can have at most ${room.max_people} people (including you)`);
  const s = toMin(body.start); const e = s + Number(body.duration_minutes);
  const overlapping = (b) => b.date === body.date && toMin(b.start) < e && toMin(b.end) > s;
  const clash = active().find((b) => overlapping(b) && b.room_id === room.id);
  if (clash) return fail(409, `${room.name} is already allocated ${clash.start}–${clash.end} to ${clash.organizer_name} ("${clash.title}")`, { suggestions: suggest(body, [me.email, ...people]) });
  for (const email of [me.email, ...people]) {
    const busy = active().find((b) => b.date === body.date && personBusy(b, email, s, e));
    if (busy) {
      return fail(409, email === me.email
        ? `You already have "${busy.title}" ${busy.start}–${busy.end}. One person can't be in two meetings at the same time.`
        : `${nameOf(email)} is already in "${busy.title}" ${busy.start}–${busy.end}.`, { suggestions: suggest(body, [me.email, ...people]) });
    }
  }
  const b = add(body.date, room.id, body.start, Number(body.duration_minutes), body.title, me.email, people, body.meeting_type, body.client_name || '', body.purpose, {
    invited: true,
    checked_in: `${body.date} ${body.start}` <= nowIST().stamp,
    online_mode: body.online_mode || 'NONE',
    is_hybrid: body.online_mode === 'ZOHO',
    meeting_link: body.online_mode === 'ZOHO' ? `https://meeting.zoho.in/join?key=demo${state.seq}` : (body.online_mode === 'EXISTING' ? body.meeting_link : ''),
    cohosts: body.online_mode === 'ZOHO' ? (body.cohosts || []) : [],
    guests: body.online_mode === 'ZOHO' ? (body.guests || []) : [],
    crm_account_id: body.crm_account_id || '',
    ...extra,
  });
  log('BOOKED', b.id, { room: room.name, date: b.date, start: b.start, end: b.end, people: b.participants.length });
  return view(b);
}

function handle(method, path, query, body) {
  const now = nowIST();
  for (const b of state.bookings) {
    const releaseAt = fromMin(Math.min(toMin(b.start) + 10, 1439));
    if (b.status === 'CONFIRMED' && !b.checked_in && `${b.date} ${releaseAt}` <= now.stamp && `${b.date} ${b.end}` > now.stamp) {
      b.status = 'RELEASED'; b.cancel_reason = 'NOT_CONFIRMED';
    }
  }
  if (!signedIn) return fail(401, 'Not signed in');
  if (path.startsWith('/admin') && !me.isAdmin) return fail(403, 'Administrator access required');
  if (path === '/me') return me;
  // Own Zoho accounts (demo): the admin "registers" a client, people connect / disconnect.
  if (path === '/me/zoho' && method === 'GET') return { available: Boolean(state.zohoClient), connected: Boolean((state.zohoConnected || {})[me.email]), connected_at: '' };
  if (path === '/me/zoho' && method === 'DELETE') { delete (state.zohoConnected || {})[me.email]; return { available: Boolean(state.zohoClient), connected: false, connected_at: '' }; }
  if (path === '/me/zoho/connect') {
    if (!state.zohoClient) return fail(400, 'Connecting Zoho accounts is not set up yet. Ask an administrator (Admin → Zoho accounts).');
    state.zohoConnected = { ...(state.zohoConnected || {}), [me.email]: true };
    return { url: '/app/meetings?zoho=connected' };
  }
  if (path === '/admin/zoho-oauth') {
    if (!me.isAdmin) return fail(403, 'Administrator access required');
    if (method === 'PUT') state.zohoClient = { id: body.client_id, secret: Boolean(body.client_secret) || Boolean((state.zohoClient || {}).secret) };
    const c = state.zohoClient || {};
    return { configured: Boolean(c.id && c.secret), client_id: c.id || '', has_secret: Boolean(c.secret), redirect_uri: `${window.location.origin}/server/booking_api/oauth/zoho/callback` };
  }
  if (path === '/users') return users;
  if (path === '/rooms') return state.rooms.filter((r) => r.is_active);
  if (path === '/holidays' || (path === '/admin/holidays' && method === 'GET')) return [...state.holidays].sort((a, b) => a.date.localeCompare(b.date));
  if (path === '/crm/accounts') {
    const qq = String(query.q || '').toLowerCase();
    return { enabled: true, accounts: qq.length < 2 ? [] : crmAccounts.filter((a) => a.name.toLowerCase().includes(qq)) };
  }
  if (path === '/availability/check') return checkSlot(query);
  if (path === '/availability') {
    return {
      date: query.date, closed: closedReason(query.date), office_start: '09:00', office_end: '20:00', slot_minutes: 15, min_duration: 15, max_duration: 120,
      max_people: 10, max_series: 12, now, rooms: state.rooms.filter((r) => r.is_active),
      bookings: active().filter((b) => b.date === query.date).map(view),
    };
  }
  if (path === '/availability/range') {
    const days = Array.from({ length: Number(query.days || 7) }, (_, i) => shift(query.from, i)).map((date) => ({ date, closed: closedReason(date) }));
    return {
      from: query.from, office_start: '09:00', office_end: '20:00', now, rooms: state.rooms.filter((r) => r.is_active), days,
      bookings: active().filter((b) => days.some((d) => d.date === b.date)).map(view),
    };
  }
  if (path === '/bookings/me') {
    const since = shift(today, -30);
    return state.bookings.filter((b) => b.date >= since && b.participants.some((p) => p.email === me.email))
      .map(view).sort((a, b) => `${a.date}${a.start}`.localeCompare(`${b.date}${b.start}`));
  }
  if (path === '/bookings' && method === 'POST') return tryBook(body);
  if (path === '/bookings/series' && method === 'POST') {
    const count = Number(body.repeat.count); const seriesId = `S${Date.now().toString(36)}`;
    let dates = [];
    if (body.repeat.frequency === 'WEEKLY') dates = Array.from({ length: count }, (_, i) => shift(body.date, i * 7));
    else { let d = body.date; while (dates.length < count) { if (!closedReason(d)) dates.push(d); d = shift(d, 1); } }
    const created = []; const skipped = [];
    for (const date of dates) {
      const r = tryBook({ ...body, date }, { series_id: seriesId });
      if (r.status && r.body) skipped.push({ date, reason: r.body.error, suggestions: r.body.suggestions || [] });
      else created.push(r);
    }
    return created.length ? { series_id: seriesId, created, skipped } : fail(409, 'None of the dates could be booked', { created, skipped });
  }
  const pm = /^\/bookings\/(\w+)\/(respond|leave|transfer)$/.exec(path);
  if (pm) {
    const b = state.bookings.find((x) => x.id === pm[1]);
    const mine = b.participants.find((p) => p.email === me.email);
    const nowStampFull = now.stamp;
    if (pm[2] === 'respond') {
      if (!mine) return fail(403, 'You are not invited to this meeting');
      if (`${b.date} ${b.start}` <= nowStampFull) return fail(400, 'The meeting has already started. Use Leave meeting instead.');
      if (body.response === 'DECLINED') {
        b.participants = b.participants.filter((p) => p.email !== me.email);
        b.declined = [...(b.declined || []).filter((p) => p.email !== me.email), { email: me.email, name: me.name }];
      } else mine.response = 'ACCEPTED';
      log(body.response === 'DECLINED' ? 'INVITE_DECLINED' : 'INVITE_ACCEPTED', b.id);
      return view(b);
    }
    if (pm[2] === 'leave') {
      if (!mine) return fail(403, 'You are not in this meeting');
      if (mine.role === 'ORGANIZER') return fail(400, "You're the host: choose a new host before leaving, or end the meeting");
      mine.left_at = fromMin(Math.max(toMin(b.start) + 1, now.minutes)); mine.response = 'ACCEPTED';
      log('LEFT_MEETING', b.id, { left_at: mine.left_at });
      return { id: b.id, left_at: mine.left_at };
    }
    const next = b.participants.find((p) => p.email === body.new_host && p.role !== 'ORGANIZER' && !p.left_at);
    if (!next) return fail(400, 'The new host must be someone in this meeting who has not left');
    const old = b.participants.find((p) => p.role === 'ORGANIZER');
    old.role = 'CO_PARTNER'; next.role = 'ORGANIZER'; next.response = 'ACCEPTED';
    if (body.leave) old.left_at = fromMin(Math.max(toMin(b.start) + 1, now.minutes));
    b.organizer_email = next.email; b.organizer_name = next.name;
    log('HOST_CHANGED', b.id, { to: next.email });
    return { ...view(b), left_at: body.leave ? old.left_at : '' };
  }
  const am = /^\/bookings\/(\w+)\/(extend|end|confirm)$/.exec(path);
  if (am) {
    const b = state.bookings.find((x) => x.id === am[1]);
    if (am[2] === 'confirm') { b.checked_in = true; log('CONFIRMED_IN_USE', b.id); return { id: b.id, checked_in: true }; }
    if (am[2] === 'extend') {
      const ne = toMin(b.end) + 15;
      const next = active().find((x) => x !== b && x.room_id === b.room_id && x.date === b.date && toMin(x.start) < ne && toMin(x.end) > toMin(b.end));
      if (next) return fail(409, `Can't extend: the room is booked from ${next.start} by ${next.organizer_name} ("${next.title}"). Please wrap up and free the room.`);
      if (ne > 1200) return fail(400, "Can't extend past office hours (20:00)");
      const peopleNext = active().find((x) => x !== b && x.date === b.date && toMin(x.start) < ne && toMin(x.end) > toMin(b.end)
        && x.participants.some((p) => b.participants.some((q) => q.email === p.email)));
      b.end = fromMin(ne); b.duration_minutes += 15; b.checked_in = true;
      log('EXTENDED', b.id, { until: b.end });
      return { ...view(b), warning: peopleNext ? `Heads-up: someone in this meeting has "${peopleNext.title}" ${peopleNext.start}–${peopleNext.end}.` : '' };
    }
    // Ends now, to the minute; the room is free immediately.
    const ne = Math.min(toMin(b.end), Math.max(toMin(b.start) + 1, now.minutes));
    const planned = b.end;
    b.end = fromMin(ne); b.duration_minutes = ne - toMin(b.start); b.checked_in = true; b.ended_at = b.end;
    log('ENDED', b.id, { ended_at: `${b.end} IST`, planned_end: planned });
    return { id: b.id, status: 'ENDED', ended_at: b.end, freed_from: b.end };
  }
  const em = /^\/bookings\/(\w+)\/(details|reinvite)$/.exec(path);
  if (em) {
    const b = state.bookings.find((x) => x.id === em[1]);
    if (!b) return fail(404, 'Booking not found');
    if (b.organizer_email !== me.email && !me.isAdmin) return fail(403, 'Only the organizer or an admin can change this booking');
    if (em[2] === 'details') {
      const next = {
        title: String(body.title ?? b.title).trim(), meeting_type: body.meeting_type || b.meeting_type, client_name: String(body.client_name ?? b.client_name ?? '').trim(), purpose: String(body.purpose ?? b.purpose).trim(),
      };
      if (!next.title) return fail(400, 'Title is required');
      if (!next.purpose) return fail(400, 'Purpose of the meeting is required');
      if (next.meeting_type === 'CLIENT' && !next.client_name) return fail(400, 'Client name is required for client meetings');
      if (next.meeting_type !== 'CLIENT') next.client_name = '';
      const changed = Object.keys(next).filter((k) => String(b[k] || '') !== String(next[k] || ''));
      Object.assign(b, next);
      if (changed.length) log('DETAILS_CHANGED', b.id, { changed: changed.join(', ') });
      return view(b);
    }
    const who = (b.declined || []).find((p) => p.email === String(body.email || '').toLowerCase());
    if (!who) return fail(400, 'Only people who declined can be re-invited');
    const busy = active().find((x) => x !== b && x.date === b.date && toMin(x.start) < toMin(b.end) && toMin(x.end) > toMin(b.start) && x.participants.some((p) => p.email === who.email));
    if (busy) return fail(409, `${who.name} is already in "${busy.title}" ${busy.start}–${busy.end}.`);
    b.declined = b.declined.filter((p) => p !== who);
    b.participants.push({ email: who.email, name: who.name, role: 'CO_PARTNER', response: 'INVITED' });
    log('REINVITED', b.id, { email: who.email });
    return view(b);
  }
  const bm = /^\/bookings\/(\w+)(\/participants)?$/.exec(path);
  if (bm) {
    const b = state.bookings.find((x) => x.id === bm[1]);
    if (method === 'DELETE' && query.scope === 'series') {
      const items = active().filter((x) => x.series_id && x.series_id === b.series_id && `${x.date} ${x.start}` > now.stamp);
      items.forEach((x) => { x.status = 'CANCELLED'; x.cancel_reason = 'SERIES_CANCELLED'; });
      log('CANCELLED', b.id, { reason: 'series', dates: items.map((x) => x.date) });
      return { series_id: b.series_id, cancelled: items.length };
    }
    if (method === 'DELETE' && `${b.date} ${b.start}` <= now.stamp) return handle('POST', `/bookings/${b.id}/end`, {}, {});
    if (method === 'DELETE') { b.status = 'CANCELLED'; b.cancel_reason = 'CANCELLED_BY_USER'; log('CANCELLED', b.id, { reason: 'by user' }); return { id: b.id, status: 'CANCELLED' }; }
    if (method === 'PATCH' && bm[2]) {
      const had = new Map(b.participants.map((p) => [p.email, p]));
      b.participants = [b.participants[0], ...body.participants.map((e) => had.get(e) || { email: e, name: nameOf(e), role: 'CO_PARTNER', response: 'INVITED' })];
      b.declined = (b.declined || []).filter((p) => !body.participants.includes(p.email));
      log('PEOPLE_CHANGED', b.id, { people: b.participants.length });
      return view(b);
    }
    if (method === 'PATCH') {
      const target = {
        room_id: String(body.room_id || b.room_id), date: body.date || b.date, start: body.start || b.start, duration_minutes: Number(body.duration_minutes || b.duration_minutes),
      };
      const closed = closedReason(target.date);
      if (closed) return fail(400, `Can't book on ${target.date}. ${closed}.`);
      const s = toMin(target.start); const e = s + target.duration_minutes;
      const clash = active().find((x) => x !== b && x.date === target.date && toMin(x.start) < e && toMin(x.end) > s
        && (x.room_id === target.room_id || x.participants.some((p) => b.participants.some((q) => q.email === p.email))));
      if (clash) return fail(409, `Not free: "${clash.title}" ${clash.start}–${clash.end} (${roomName(clash.room_id)})`, { suggestions: suggest({ ...target }, b.participants.map((p) => p.email), b.id) });
      const from = `${roomName(b.room_id)} ${b.date} ${b.start}–${b.end}`;
      Object.assign(b, target, { end: fromMin(e), checked_in: false });
      log('RESCHEDULED', b.id, { from, to: `${roomName(b.room_id)} ${b.date} ${b.start}–${b.end}` });
      return view(b);
    }
  }
  if (path === '/reports/time-spent') {
    const done = active().filter((b) => b.date >= query.from && b.date <= query.to && `${b.date} ${b.end}` <= now.stamp);
    const per = new Map();
    for (const b of done) {
      for (const p of b.participants.filter((x) => x.response !== 'INVITED')) {
        const mins = p.left_at ? toMin(p.left_at) - toMin(b.start) : b.duration_minutes;
        const u = per.get(p.email) || {
          email: p.email, name: p.name, department: (users.find((x) => x.email === p.email) || {}).department || '', meetings: 0,
          total_minutes: 0, organizer_minutes: 0, copartner_minutes: 0, internal_minutes: 0, client_minutes: 0, rooms: {},
        };
        u.meetings += 1; u.total_minutes += mins;
        u[p.role === 'ORGANIZER' ? 'organizer_minutes' : 'copartner_minutes'] += mins;
        u[b.meeting_type === 'CLIENT' ? 'client_minutes' : 'internal_minutes'] += mins;
        u.rooms[b.room_id] = (u.rooms[b.room_id] || 0) + mins;
        per.set(p.email, u);
      }
    }
    const clients = {};
    done.filter((b) => b.meeting_type === 'CLIENT').forEach((b) => {
      clients[b.client_name] = clients[b.client_name] || { client_name: b.client_name, meetings: 0, minutes: 0 };
      clients[b.client_name].meetings += 1; clients[b.client_name].minutes += b.duration_minutes;
    });
    return {
      from: query.from, to: query.to, rooms: state.rooms.map((r) => ({ id: r.id, name: r.name })),
      users: [...per.values()].filter((u) => !query.department || u.department === query.department).sort((a, b) => b.total_minutes - a.total_minutes),
      departments: [...new Set(users.map((u) => u.department))].sort(),
      clients: Object.values(clients).sort((a, b) => b.minutes - a.minutes),
      utilization: state.rooms.map((r) => {
        const mins = done.filter((b) => b.room_id === r.id).reduce((s, b) => s + b.duration_minutes, 0);
        return { room_id: r.id, name: r.name, meetings: done.filter((b) => b.room_id === r.id).length, booked_minutes: mins, utilization_pct: Math.round((mins / (22 * 720)) * 1000) / 10 };
      }),
    };
  }
  if (path === '/admin/rooms' && method === 'GET') return state.rooms;
  if (path === '/admin/rooms' && method === 'POST' && state.rooms.some((x) => x.name.toLowerCase() === String(body.name).trim().toLowerCase())) {
    return fail(400, `A room named "${body.name}" already exists`);
  }
  if (path === '/admin/rooms' && method === 'POST') { const r = { ...body, id: nextId() }; state.rooms.push(r); log('ROOM_ADDED', '', { room: r.name }); return r; }
  const cancelUpcomingIn = (roomId, reason) => {
    const items = active().filter((b) => b.room_id === roomId && `${b.date} ${b.start}` > now.stamp);
    items.forEach((b) => { b.status = 'CANCELLED'; b.cancel_reason = reason; });
    return items.length;
  };
  const act = /^\/admin\/rooms\/(\w+)\/active$/.exec(path);
  if (act && method === 'POST') {
    const r = state.rooms.find((x) => x.id === act[1]);
    const cancelled = r.is_active && !body.active ? cancelUpcomingIn(r.id, 'ROOM_DISABLED') : 0;
    r.is_active = Boolean(body.active);
    log(body.active ? 'ROOM_ACTIVATED' : 'ROOM_DEACTIVATED', '', { room: r.name, cancelled });
    return { ...r, cancelled };
  }
  const del = /^\/admin\/rooms\/(\w+)$/.exec(path);
  if (del && method === 'DELETE') {
    const r = state.rooms.find((x) => x.id === del[1]);
    const cancelled = cancelUpcomingIn(r.id, 'ROOM_REMOVED');
    const used = state.bookings.some((b) => b.room_id === r.id);
    state.rooms = state.rooms.filter((x) => x.id !== r.id);
    log('ROOM_DELETED', '', { room: r.name, cancelled });
    return { id: r.id, name: r.name, deleted: used ? 'archived' : 'removed', cancelled };
  }
  const up = /^\/admin\/rooms\/(\w+)\/upcoming$/.exec(path);
  if (up) return { count: active().filter((b) => b.room_id === up[1] && `${b.date} ${b.start}` > now.stamp).length };
  const rm = /^\/admin\/rooms\/(\w+)$/.exec(path);
  if (rm && method === 'PUT') {
    const r = state.rooms.find((x) => x.id === rm[1]);
    const disabling = r.is_active && body.is_active === false;
    Object.assign(r, body, { id: r.id });
    let cancelled = 0;
    if (disabling) {
      active().filter((b) => b.room_id === r.id && `${b.date} ${b.start}` > now.stamp).forEach((b) => { b.status = 'CANCELLED'; b.cancel_reason = 'ROOM_DISABLED'; cancelled += 1; });
    }
    log('ROOM_UPDATED', '', { room: r.name, active: r.is_active, cancelled });
    return { ...r, cancelled };
  }
  if (path === '/admin/holidays/import' && method === 'POST') {
    const added = []; const skipped = [];
    for (const h of body.holidays || []) {
      if (state.holidays.some((x) => x.date === h.date)) { skipped.push({ ...h, reason: 'Already a holiday' }); continue; }
      state.holidays.push({ id: nextId(), date: h.date, name: h.name }); added.push(h);
    }
    log('HOLIDAYS_IMPORTED', '', { added: added.length, skipped: skipped.length });
    return { added, skipped, holidays: [...state.holidays].sort((a, b) => a.date.localeCompare(b.date)) };
  }
  if (path === '/admin/holidays' && method === 'POST') {
    if (state.holidays.some((h) => h.date === body.date)) return fail(400, `${body.date} is already a holiday`);
    state.holidays.push({ id: nextId(), date: body.date, name: body.name }); log('HOLIDAY_ADDED', '', body);
    return [...state.holidays].sort((a, b) => a.date.localeCompare(b.date));
  }
  const hm = /^\/admin\/holidays\/(\w+)$/.exec(path);
  if (hm && method === 'DELETE') { state.holidays = state.holidays.filter((h) => h.id !== hm[1]); log('HOLIDAY_REMOVED', '', { id: hm[1] }); return state.holidays; }
  if (path === '/admin/limits' && method === 'GET') return state.limits;
  if (path === '/admin/limits' && method === 'PUT') { state.limits = { ...state.limits, ...body }; log('LIMITS_CHANGED', '', state.limits); return state.limits; }
  if (path === '/admin/audit') return state.audit.filter((a) => a.at.slice(0, 10) >= query.from && a.at.slice(0, 10) <= query.to);
  return fail(404, 'Not found');
}

const realFetch = window.fetch.bind(window);
window.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url, window.location.origin);
  if (!url.pathname.startsWith('/server/booking_api')) return realFetch(input, init);
  const path = url.pathname.replace('/server/booking_api', '');
  const method = (init.method || 'GET').toUpperCase();
  loadState(); // pick up bookings made in other tabs / by other demo users
  const out = handle(method, path, Object.fromEntries(url.searchParams), init.body ? JSON.parse(init.body) : {});
  saveState();
  await new Promise((r) => setTimeout(r, 150));
  const isFail = out && out.status && out.body;
  return new Response(JSON.stringify(isFail ? out.body : out), {
    status: isFail ? out.status : (method === 'POST' ? 201 : 200), headers: { 'Content-Type': 'application/json' },
  });
};
console.info('[demo] Mock booking API active: sample data, nothing is saved.');
