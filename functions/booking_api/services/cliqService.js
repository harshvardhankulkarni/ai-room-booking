// Zoho Cliq: the /bookroom form and the "Rooms" widget. The Cliq scripts (Deluge) only pass things
// through: they call these endpoints as the person using Cliq (bot key + their email) and return the
// map unchanged. So the wording, rules and layout live here, where they're tested.
const cfg = require('../lib/config');
const { HttpError, badRequest } = require('../lib/errors');
const {
  toMinutes, fromMinutes, nowIST, addMinutes, isValidDate,
} = require('../lib/time');
const { esc, query } = require('../lib/db');
const bookings = require('./bookingService');
const suggest = require('./suggestService');
const { listRooms } = require('./roomService');

const FORM = 'roombookingform'; // Cliq form name; its submit handler is the Cliq function below
const SUBMIT_FUNCTION = 'roombookingsubmit';
const WIDGET_FUNCTION = 'roombookingwidget';
const MAX_SUGGESTIONS = 3;

// While testing (Development), only the people in CLIQ_ALLOWED_USERS can use Room Booking in Cliq;
// everyone else gets a short note and nothing is booked. Empty/unset = everyone (Production).
const NOT_YET = 'Room Booking is not available in Cliq yet. Please use the Room Booking app for now.';
function allowed(user) {
  const list = String(process.env.CLIQ_ALLOWED_USERS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  return !list.length || list.includes(String(user.email).toLowerCase());
}

const appUrl = (page = '') => `${String(process.env.APP_URL || '').replace(/index\.html$/, '')}${page}`;
const dayLabel = (date, today) => {
  if (date === today) return 'Today';
  if (date === addMinutes(`${today} 00:00:00`, 24 * 60).slice(0, 10)) return 'Tomorrow';
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', {
    weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC',
  });
};
const durationText = (m) => [Math.floor(m / 60) ? `${Math.floor(m / 60)} h` : '', m % 60 ? `${m % 60} min` : ''].filter(Boolean).join(' ');

// ---------- Quick text: "/bookroom tomorrow 3pm 1h Sprint review" ----------

/** Reads a day, start time and length from free text; the rest is the title. */
function parseQuick(text, now = nowIST()) {
  const out = {};
  const rest = [];
  for (const word of String(text || '').trim().split(/\s+/).filter(Boolean)) {
    const w = word.toLowerCase();
    let m;
    if (/^\{?@/.test(w)) continue; // a mention: the people come from Cliq's mention list
    if (w === 'today') out.date = now.date;
    else if (w === 'tomorrow' || w === 'tmrw') out.date = addMinutes(`${now.date} 00:00:00`, 24 * 60).slice(0, 10);
    else if (/^\d{4}-\d{2}-\d{2}$/.test(w) && isValidDate(w)) out.date = w;
    else if ((m = w.match(/^(\d{1,2})[/.-](\d{1,2})$/))) {
      const year = now.date.slice(0, 4);
      const d = `${year}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
      if (isValidDate(d)) out.date = d;
      else rest.push(word);
    } else if ((m = w.match(/^(\d{1,2})(?::(\d{2}))?(am|pm)$/)) || (m = w.match(/^(\d{1,2}):(\d{2})()$/))) {
      let h = Number(m[1]) % (m[3] ? 12 : 24);
      if (m[3] === 'pm') h += 12;
      out.start = fromMinutes(h * 60 + Number(m[2] || 0));
    } else if ((m = w.match(/^(\d+(?:\.\d+)?)(h|hr|hrs|hour|hours)$/))) out.duration = Math.round(Number(m[1]) * 60);
    else if ((m = w.match(/^(\d+)(m|min|mins|minutes)$/))) out.duration = Number(m[1]);
    else rest.push(word);
  }
  if (rest.length) out.title = rest.join(' ');
  return out;
}

// ---------- The booking form ----------

function startOptions(date, now) {
  const first = date === now.date ? Math.ceil(now.minutes / cfg.SLOT_MINUTES) * cfg.SLOT_MINUTES : 0;
  const out = [];
  for (let m = Math.max(toMinutes(cfg.OFFICE_START), first); m + cfg.MIN_DURATION <= toMinutes(cfg.OFFICE_END); m += cfg.SLOT_MINUTES) out.push(fromMinutes(m));
  return out;
}

/**
 * The Cliq form behind /bookroom (and the widget's Book buttons). `prefill` comes from quick text
 * or a widget button: { date, start, duration, title, room_id }.
 */
async function bookingForm(app, user, prefill = {}, mentionIds = []) {
  if (!allowed(user)) return { text: NOT_YET };
  const now = nowIST();
  let date = prefill.date && prefill.date >= now.date ? prefill.date : now.date;
  if (!startOptions(date, now).length) date = addMinutes(`${now.date} 00:00:00`, 24 * 60).slice(0, 10);
  const starts = startOptions(date, now);
  const start = starts.includes(prefill.start) ? prefill.start : starts[0];
  const durations = [];
  for (let d = cfg.MIN_DURATION; d <= cfg.MAX_DURATION; d += cfg.SLOT_MINUTES) durations.push(d);
  const duration = durations.includes(Number(prefill.duration)) ? Number(prefill.duration) : Math.min(30, cfg.MAX_DURATION);
  const rooms = (await listRooms(app)).filter((r) => r.is_active);
  const room = rooms.some((r) => String(r.id) === String(prefill.room_id)) ? String(prefill.room_id) : 'any';
  const option = (label, value) => ({ label, value: String(value) });

  return {
    type: 'form',
    title: 'Book a room',
    name: FORM,
    hint: `Times are IST. Today the office is open ${cfg.OFFICE_START}–${cfg.OFFICE_END}.`,
    button_label: 'Book',
    action: { type: 'invoke.function', name: SUBMIT_FUNCTION },
    // Cliq rejects the whole form for any field it doesn't accept: every input except a toggle needs a
    // placeholder, and text fields allow at most 100 characters (see the field-rules test).
    inputs: [
      {
        type: 'text', name: 'title', label: 'Meeting title', placeholder: 'e.g. Sprint review', mandatory: true, max_length: 100, ...(prefill.title ? { value: String(prefill.title).slice(0, 100) } : {}),
      },
      {
        type: 'date', name: 'date', label: 'Day', placeholder: 'Pick the day', mandatory: true, value: date,
      },
      {
        type: 'select', name: 'start', label: 'From (IST)', placeholder: 'Start time', mandatory: true, options: starts.map((s) => option(s, s)), value: start,
      },
      {
        type: 'select', name: 'duration', label: 'How long', placeholder: 'Length', mandatory: true, options: durations.map((d) => option(durationText(d), d)), value: String(duration),
      },
      {
        type: 'select',
        name: 'room',
        label: 'Room',
        placeholder: 'Pick a room',
        mandatory: true,
        options: [option('Any free room', 'any'), ...rooms.map((r) => option(`${r.name} (up to ${r.max_people})`, r.id))],
        value: room,
      },
      {
        type: 'native_select', name: 'people', label: 'Invite people', placeholder: 'Colleagues to invite (optional)', data_source: 'contacts', ...(mentionIds.length ? { value: mentionIds.map(String).join(',') } : {}), filter: ['colleagues', 'skip_current_user'], multiple: true, max_selections: Math.min(cfg.MAX_PEOPLE - 1, 10), mandatory: false,
      },
      {
        type: 'select', name: 'meeting_type', label: 'Meeting type', placeholder: 'Internal or client', mandatory: true, options: [option('Internal', 'INTERNAL'), option('Client meeting', 'CLIENT')], value: 'INTERNAL',
      },
      {
        type: 'text', name: 'client_name', label: 'Client name (client meetings)', placeholder: 'e.g. Northwind Motors', mandatory: false, max_length: 100,
      },
      {
        type: 'textarea', name: 'purpose', label: 'Purpose', placeholder: 'What the meeting is for', mandatory: true,
      },
      {
        type: 'toggle', name: 'online', label: 'Create a Zoho Meeting link', value: false,
      },
    ],
  };
}

// ---------- Submitting the form ----------

// Cliq sends a select as { label, value } (sometimes a plain value); multi-selects as a list or a
// comma-separated string; dates as yyyy-MM-dd (or dd/MM/yyyy, or epoch ms). Accept all of them.
const one = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? (v.value ?? v.id ?? v.email ?? '') : v ?? '');
const many = (v) => {
  if (v === undefined || v === null || v === '') return [];
  if (Array.isArray(v)) return v.map(one).map(String).filter(Boolean);
  if (typeof v === 'object') return [String(one(v))].filter(Boolean);
  return String(v).split(',').map((s) => s.trim()).filter(Boolean);
};
function dateOf(v) {
  const s = String(one(v)).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  if (/^\d{12,}$/.test(s)) return new Date(Number(s) + 330 * 60000).toISOString().slice(0, 10);
  return s;
}
const truthy = (v) => [true, 'true', 'on', 'yes', '1'].includes(typeof v === 'string' ? v.toLowerCase() : v);

/** Cliq people (Zoho user ids, or emails) → company emails. Unknown people are refused. */
async function peopleEmails(app, ids) {
  const emails = ids.filter((x) => x.includes('@')).map((x) => x.toLowerCase());
  const zuids = ids.filter((x) => !x.includes('@') && /^\d+$/.test(x));
  if (zuids.length) {
    const rows = await query(app, 'OrgUsers', `SELECT email, zuid FROM OrgUsers WHERE zuid IN (${zuids.map((z) => `'${esc(z)}'`).join(',')}) AND is_active = true`);
    const found = new Map(rows.map((r) => [String(r.zuid), String(r.email).toLowerCase()]));
    const missing = zuids.filter((z) => !found.has(z));
    if (missing.length) throw badRequest("Some of the people you picked aren't in Room Booking yet (not in the company directory)");
    emails.push(...zuids.map((z) => found.get(z)));
  }
  return [...new Set(emails)];
}

/** Form values → the same body the web app sends to POST /bookings. People: Cliq user ids (zuid) or emails. */
async function bookingBody(app, values) {
  const emails = await peopleEmails(app, many(values.people));
  return {
    title: String(one(values.title)).trim(),
    date: dateOf(values.date),
    start: String(one(values.start)).trim(),
    duration_minutes: Number(one(values.duration)),
    room: String(one(values.room) || 'any'),
    participants: [...new Set(emails)],
    meeting_type: String(one(values.meeting_type) || 'INTERNAL').toUpperCase(),
    client_name: String(one(values.client_name) || '').trim(),
    purpose: String(one(values.purpose) || '').trim(),
    online_mode: truthy(one(values.online)) ? 'ZOHO' : 'NONE',
  };
}

// "Any free room": the smallest active room that fits everyone and is free for the whole meeting.
async function pickRoom(app, user, body) {
  const people = body.participants.length + 1;
  const rooms = (await listRooms(app)).filter((r) => r.is_active && r.max_people >= people).sort((a, b) => a.max_people - b.max_people);
  for (const r of rooms) {
    const res = await suggest.check(app, user, {
      room_id: r.id, date: body.date, start: body.start, duration_minutes: body.duration_minutes, participants: body.participants,
    });
    if (res.available) return { room: r };
    if (res.conflict && res.conflict.type === 'person') return { conflict: res.conflict.message }; // no room helps
  }
  return { conflict: rooms.length ? 'No room is free for the whole meeting at that time' : `No room fits ${people} people` };
}


async function alternatives(app, user, body) {
  const list = await suggest.suggestFor(app, user, { ...body, room_id: body.room_id || null }).catch(() => []);
  return list.slice(0, MAX_SUGGESTIONS).map((x) => `${x.room_name} ${x.date === body.date ? '' : `${dayLabel(x.date, nowIST().date)} `}${x.start}`);
}

// Why a form can't be booked, as Cliq's form_error (the form stays open and shows it). Cliq shows only
// "Something went wrong" when the message is too long, so: the reason's first sentence (cut if needed)
// plus as many free alternatives as fit, at most FORM_ERROR_MAX characters in all.
const FORM_ERROR_MAX = 100;
function formError(reason, alternativesList = []) {
  let text = String(reason || "Can't book this").split(/(?<=\.)\s/)[0].replace(/\.*$/, '.');
  if (text.length > FORM_ERROR_MAX - 1) text = `${text.slice(0, FORM_ERROR_MAX - 2)}…`;
  const free = [];
  for (const a of alternativesList) {
    if (`${text} Free: ${[...free, a].join(', ')}`.length > FORM_ERROR_MAX) break;
    free.push(a);
  }
  return { type: 'form_error', text: free.length ? `${text} Free: ${free.join(', ')}` : text };
}

/**
 * Books the room from the form. Cliq lets a form submit answer with form_error (the form stays open
 * and shows why, next to the field) or a message; so: why it can't be booked, or "✅ Booked …".
 */
async function submitForm(app, user, values = {}) {
  if (!allowed(user)) return { type: 'form_error', text: NOT_YET };
  let body;
  try {
    body = await bookingBody(app, values);
    if (body.room === 'any') {
      const pick = await pickRoom(app, user, body);
      if (!pick.room) {
        const alt = await alternatives(app, user, body);
        return formError(pick.conflict, alt);
      }
      body.room_id = pick.room.id;
    } else body.room_id = body.room;
    const b = await bookings.createBooking(app, user, body);
    const others = body.participants.length;
    return {
      text: `✅ Booked ${b.room_name || 'the room'}: ${dayLabel(body.date, nowIST().date)} ${b.start}–${b.end}, "${b.title}".`
        + `${others ? ` ${others} ${others === 1 ? 'person is' : 'people are'} invited.` : ''} Details are on their way from RoomBot.`,
    };
  } catch (err) {
    if (!(err instanceof HttpError) || err.status >= 500) throw err;
    if (err.status === 409 && body) {
      const alt = await alternatives(app, user, body);
      return formError(err.message, alt);
    }
    return formError(err.message);
  }
}

// ---------- The "Rooms" widget ----------

function roomNow(data, room) {
  const items = data.bookings.filter((b) => String(b.room_id) === String(room.id)).sort((a, b) => a.start.localeCompare(b.start));
  const now = data.now.minutes;
  if (data.closed) return { free: false, text: `Closed: ${data.closed}` };
  if (now >= toMinutes(data.office_end)) return { free: false, text: 'Closed for today' };
  const current = items.find((b) => toMinutes(b.start) <= now && toMinutes(b.end) > now);
  if (current) return { free: false, text: `In use until ${current.end} (${current.organizer_name})` };
  const next = items.find((b) => toMinutes(b.start) > now);
  return { free: true, text: next ? `Free until ${next.start}` : 'Free for the rest of the day' };
}

// Widget buttons run the widget creator's function; Cliq rejects an owner key here.
const button = (label, id) => ({
  label, type: 'invoke.function', name: WIDGET_FUNCTION, id,
});
const link = (label, url) => ({ label, type: 'open.url', url });

/** The widget: "Rooms now" (status + book buttons) and "My meetings" (next meetings + join links). */
async function widget(app, user, { tab } = {}) {
  const now = nowIST();
  const active = tab === 'mine' ? 'mine' : 'rooms';
  const tabs = [{ label: 'Rooms now', id: 'rooms' }, { label: 'My meetings', id: 'mine' }];
  if (!allowed(user)) {
    return {
      type: 'applet', tabs, active_tab: active, sections: [{ id: 1, elements: [{ type: 'title', text: 'Room Booking' }, { type: 'text', text: NOT_YET }] }],
    };
  }
  const sections = [];
  // Cliq runs widget-button functions only for their creator (a widget button can't name an owner),
  // so for everyone else the Book buttons open the app's Schedule page, and /bookroom is suggested.
  const owner = String(process.env.CLIQ_FUNCTION_OWNER || '').toLowerCase();
  const creator = !owner || owner === String(user.email).toLowerCase();
  const book = (label, id) => (creator ? button(label, id) : link(label, appUrl(`schedule?date=${now.date}`)));

  if (active === 'rooms') {
    const data = await bookings.availability(app, now.date);
    const slot = cfg.SLOT_MINUTES;
    const from = Math.max(toMinutes(cfg.OFFICE_START), Math.ceil(now.minutes / slot) * slot);
    const elements = [{ type: 'title', text: `Rooms at ${fromMinutes(now.minutes)} IST` }];
    const quick = [];
    for (const room of data.rooms.filter((r) => r.is_active !== false)) {
      const s = roomNow(data, room);
      elements.push({ type: 'text', text: `${s.free ? '🟢' : '🔴'} *${room.name}* (up to ${room.max_people}): ${s.text}` });
      if (s.free && quick.length < 4 && from + cfg.MIN_DURATION <= toMinutes(cfg.OFFICE_END)) quick.push(book(`Book ${room.name}`, `book:${room.id}:${fromMinutes(from).replace(':', '')}`));
    }
    elements.push({ type: 'buttons', buttons: [...quick, book('Book another time', 'book')].slice(0, 5) });
    if (!creator) elements.push({ type: 'text', text: 'Tip: type /bookroom in any chat to book from Cliq.' });
    sections.push({ id: 1, elements });
  } else {
    const mine = (await bookings.myBookings(app, user))
      .filter((b) => b.status === 'CONFIRMED' && `${b.date} ${b.end}` > `${now.date} ${fromMinutes(now.minutes)}`)
      .slice(0, 5);
    const elements = [{ type: 'title', text: 'Your next meetings' }];
    if (!mine.length) elements.push({ type: 'text', text: 'Nothing coming up. Use /bookroom or the button below to book a room.' });
    for (const b of mine) {
      const live = `${b.date} ${b.start}` <= `${now.date} ${fromMinutes(now.minutes)}`;
      const me = b.participants.find((p) => p.email === user.email) || {};
      const answer = b.organizer_email === user.email ? 'You host' : me.response === 'INVITED' ? 'Waiting for your answer' : 'You accepted';
      elements.push({ type: 'text', text: `*${b.title}*${live ? ' (in progress)' : ''}\n${dayLabel(b.date, now.date)} ${b.start}–${b.end}, ${b.room_name}. ${answer}.` });
      const actions = [];
      if (b.meeting_link) actions.push(link('Join online', b.meeting_link));
      if (process.env.APP_URL) actions.push(link('Open', appUrl(`meetings?id=${b.id}`)));
      if (actions.length) elements.push({ type: 'buttons', buttons: actions });
    }
    elements.push({ type: 'buttons', buttons: [book('Book a room', 'book'), ...(process.env.APP_URL ? [link('Open Room Booking', appUrl())] : [])] });
    sections.push({ id: 1, elements: elements.slice(0, 20) });
  }
  return {
    type: 'applet', tabs, active_tab: active, sections,
  };
}

/** A widget button: "book" opens the form; "book:<room>:<HHMM>" opens it filled in for that room now. */
async function widgetAction(app, user, id) {
  if (!allowed(user)) return { text: NOT_YET };
  const [kind, room, hhmm] = String(id || '').split(':');
  if (kind !== 'book') throw badRequest('Unknown action');
  return bookingForm(app, user, room ? { room_id: room, start: hhmm ? `${hhmm.slice(0, 2)}:${hhmm.slice(2)}` : undefined } : {});
}

module.exports = {
  parseQuick, bookingForm, bookingBody, submitForm, widget, widgetAction, FORM, SUBMIT_FUNCTION, WIDGET_FUNCTION,
};
