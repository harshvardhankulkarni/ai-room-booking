// Cron (every 1 min): deliver queued notifications, send "are you using the room?" reminders,
// "still going?" prompts, auto-release unconfirmed bookings, post the reception digest and
// clean up half-created bookings.
// Every people-notification goes by Zoho Cliq AND email to the organizer and every participant.
// Zoho Calendar / CRM / Meeting are kept in sync with every change.
const catalyst = require('zcatalyst-sdk-node');
const cliq = require('./channels/cliq');
const calendar = require('./channels/calendar');
const mail = require('./channels/mail');
const crm = require('./channels/crm');
const zmeeting = require('./channels/zmeeting');
const userAuth = require('./zohoUserAuth');
const reception = require('./channels/reception');
const cliqStatus = require('./channels/cliqstatus');
const backup = require('./backup');

const MAX_ATTEMPTS = 5;
const STALE_PENDING_MS = 5 * 60000;

const esc = (v) => String(v).replace(/['"\\;]/g, '');
const ist = (offsetMin = 0) => new Date(Date.now() + (330 + offsetMin) * 60000).toISOString().slice(0, 19).replace('T', ' ');
const norm = (s) => String(s || '').slice(0, 19);
const html = (s) => String(s || '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const hm = (s) => norm(s).slice(11, 16);
const prettyDay = (date) => new Date(`${String(date).slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', {
  weekday: 'short', day: '2-digit', month: 'short', timeZone: 'UTC',
});

// Catalyst row IDs are 64-bit: keep them as digit strings (Number() rounds IDs above 2^53).
const sqlId = (v) => { const s = String(v ?? '').trim(); return /^\d{1,19}$/.test(s) ? s : '0'; };

async function q(app, table, sql) {
  return ((await app.zcql().executeZCQLQuery(sql)) || []).map((r) => r[table]);
}

const isTrue = (v) => v === true || v === 'true';
const when = (b) => `${prettyDay(norm(b.start_time))}, ${hm(b.start_time)}–${hm(b.end_time)} IST`;

async function context(app, bookingId) {
  const [booking] = await q(app, 'Bookings', `SELECT * FROM Bookings WHERE ROWID = ${sqlId(bookingId)}`);
  if (!booking) return null;
  const [room] = await q(app, 'Rooms', `SELECT * FROM Rooms WHERE ROWID = ${sqlId(booking.room_id)}`);
  const participants = await q(app, 'BookingParticipants', `SELECT * FROM BookingParticipants WHERE booking_id = ${sqlId(bookingId)}`);
  return { booking, roomName: room ? room.name : 'Conference room', participants };
}

const active = (ctx) => ctx.participants.filter((p) => p.status === 'CONFIRMED');
const emailsOf = (rows) => rows.map((p) => p.user_email);

// "In a meeting" Cliq status (channels/cliqstatus.js): the host and people who accepted, while they're
// in the meeting. cliq_status_until on their participant row = the end time the status was set for.
const inMeeting = (p) => p.status === 'CONFIRMED' && !p.left_at && (p.role === 'ORGANIZER' || p.response === 'ACCEPTED');
const epochOf = (stamp) => Date.parse(`${norm(stamp).replace(' ', 'T')}Z`) - 330 * 60000;

async function clearInMeeting(app, ctx, onlyEmail) {
  const now = ist();
  const shown = ctx.participants.filter((p) => norm(p.cliq_status_until) > now && (!onlyEmail || p.user_email === onlyEmail));
  for (const p of shown) {
    try {
      await cliqStatus.clear(app, p.user_email);
      await app.datastore().table('BookingParticipants').updateRow({ ROWID: p.ROWID, cliq_status_until: '' });
    } catch (err) {
      console.error('cliq status clear failed', p.user_email, err && err.message);
    }
  }
}

async function recipients(app, emails) {
  if (!emails.length) return [];
  const rows = await q(app, 'OrgUsers', `SELECT email, zuid FROM OrgUsers WHERE email IN (${emails.map((e) => `'${esc(e)}'`).join(',')})`);
  const ids = new Map(rows.map((r) => [String(r.email).toLowerCase(), r.zuid]));
  return emails.map((email) => ({ email, zuid: ids.get(email) || '' }));
}

// The web app's address; pages are …/app/meetings etc. An APP_URL that still ends in
// index.html is trimmed so links never show it.
const appHome = () => String(process.env.APP_URL || '').replace(/index\.html$/, '');
const appLink = () => (process.env.APP_URL ? `\n${appHome()}` : '');
const jsonList = (v) => { try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } };
const joinLine = (b) => {
  if (!b.meeting_link) return '';
  const cohosts = jsonList(b.meeting_cohosts);
  return `
🎥 Join online: ${b.meeting_link}${cohosts.length ? `
Co-hosts: ${cohosts.join(', ')}` : ''}`;
};
async function zuidOf(app, email) {
  const [u] = await q(app, 'OrgUsers', `SELECT zuid FROM OrgUsers WHERE email = '${esc(email)}'`);
  return u && u.zuid ? String(u.zuid) : '';
}
// ---- Structured Cliq cards ----
// Every message is a card: a title, the meeting details with each person's answer, and buttons.
// Answer buttons run the RoomBot Cliq function (roombookingreply), which records the answer in the app.
const personState = (p) => {
  if (p.role === 'ORGANIZER') return 'host';
  if (p.status === 'DECLINED' || p.response === 'DECLINED') return 'declined';
  if (p.left_at) return `left at ${hm(p.left_at)}`;
  return p.response === 'INVITED' ? 'awaiting reply' : 'accepted';
};
const peopleLine = (ctx) => ctx.participants.filter((p) => p.status !== 'CANCELLED')
  .map((p) => `${p.user_name || p.user_email} (${personState(p)})`).join(', ');

function detailRows(ctx, extraRows = []) {
  const b = ctx.booking;
  // A row in extraRows replaces the standard row with the same label (e.g. "Purpose: was → now").
  const given = new Set(extraRows.flatMap((r) => Object.keys(r)));
  return [...extraRows, ...[
    { Meeting: b.title },
    { Room: ctx.roomName },
    { When: when(b) },
    { Host: b.organizer_name },
    { Type: b.meeting_type === 'CLIENT' ? `Client meeting: ${b.client_name}` : 'Internal meeting' },
    ...(b.purpose ? [{ Purpose: b.purpose }] : []),
    { People: peopleLine(ctx) },
    ...(b.meeting_link ? [{ Online: b.meeting_link }] : []),
  ].filter((r) => !Object.keys(r).some((k) => given.has(k)))];
}

// Detail changes shown on the card's own rows: Meeting / Type / Purpose read "was → now".
const CHANGE_ROW = { title: 'Meeting', meeting_type: 'Type', client_name: 'Type', purpose: 'Purpose' };
function changeRows(changes) {
  const byRow = new Map();
  for (const c of changes) {
    const key = CHANGE_ROW[c.field] || c.label;
    byRow.set(key, [...(byRow.get(key) || []), `${c.from || '(none)'} → ${c.to || '(none)'}`]);
  }
  return [...byRow].map(([k, v]) => ({ [k]: v.join('; ') }));
}

const ANSWERS = {
  invite: [['Accept', 'ACCEPTED', '+'], ['Decline', 'DECLINED', '-']],
  start: [["Yes, it's running", 'START_YES', '+'], ['No, free the room', 'START_NO', '-']],
  end: [['Extend 15 min', 'EXTEND', '+'], ['End & free room', 'END', '-']],
};
// One page of the web app, e.g. a meeting in My meetings.
const pageLink = (hash) => `${appHome()}${hash}`;

function cardButtons(bookingId, kind) {
  const owner = process.env.CLIQ_FUNCTION_OWNER;
  const answers = (ANSWERS[kind] || []).map(([label, answer, type]) => ({
    label,
    type,
    key: `${answer}:${bookingId}`,
    action: { type: 'invoke.function', data: { name: process.env.CLIQ_REPLY_FUNCTION || 'roombookingreply', ...(owner ? { owner } : {}) } },
    // env tells the RoomBot function which app (Development / Production) the booking lives in.
    arguments: { booking: String(bookingId), answer, ...(process.env.CATALYST_ENVIRONMENT ? { env: process.env.CATALYST_ENVIRONMENT } : {}) },
  }));
  const open = process.env.APP_URL
    ? [{ label: 'Open My meetings', type: '+', action: { type: 'open.url', data: { web: pageLink(`meetings?id=${bookingId}`) } } }]
    : [];
  return [...answers, ...open];
}
const cardOf = (ctx, msg) => ({
  card: { title: msg.title || msg.headline, theme: 'modern-inline' },
  slides: [{ type: 'label', title: 'Meeting details', data: detailRows(ctx, msg.rows) }],
  buttons: cardButtons(ctx.booking.ROWID, msg.buttons),
});

// One email layout for every notification: headline, optional note, meeting details, link to the app.
function mailBody(ctx, headline, note) {
  const b = ctx.booking;
  const type = b.meeting_type === 'CLIENT' ? `Client meeting: ${b.client_name}` : 'Internal meeting';
  const row = (k, v) => `<tr><td style="color:#667085;padding:4px 16px 4px 0">${k}</td><td style="padding:4px 0">${v}</td></tr>`;
  const text = (k, v) => row(k, html(v));
  const cohosts = jsonList(b.meeting_cohosts);
  const join = (b.meeting_link ? row('Online', `<a href="${html(b.meeting_link)}">${b.online_mode === 'EXISTING' ? 'Join the online meeting' : 'Join Zoho Meeting'}</a>`) : '')
    + (b.meeting_link && cohosts.length ? text('Co-hosts', cohosts.join(', ')) : '');
  const button = process.env.APP_URL
    ? `<p><a href="${html(pageLink(`meetings?id=${b.ROWID}`))}" style="background:#007a8e;color:#fff;padding:8px 14px;border-radius:6px;text-decoration:none">Open My meetings</a></p>`
    : '';
  const base = String(process.env.APP_URL || '').replace(/\/(index\.html)?$/, '');
  const logo = base ? `<p><img src="${html(base)}/logo-email.png" alt="Room Booking" width="140" style="display:block;border:0"></p>` : '';
  return '<div style="font-family:Segoe UI,Arial,sans-serif;color:#231f20;max-width:560px">'
    + `${logo}<div style="border-top:3px solid #0094ac;padding-top:12px">`
    + `<p style="font-size:16px"><b>${html(headline)}</b></p>${note ? `<p>${html(note).replace(/\n/g, '<br>')}</p>` : ''}`
    + `<table>${text('Meeting', b.title)}${text('Room', ctx.roomName)}${text('When', when(b))}${text('Type', type)}`
    + `${text('Purpose', b.purpose)}${text('Organizer', b.organizer_name)}`
    + `${text('People', active(ctx).map((p) => p.user_name || p.user_email).join(', '))}${join}</table>${button}`
    + '<p style="color:#667085;font-size:12px">Room Booking</p></div></div>';
}

// Each outbox step is recorded in payload.done so a retry never repeats a finished step.
async function step(payload, name, fn) {
  payload.done = payload.done || {};
  if (payload.done[name]) return;
  await fn();
  payload.done[name] = true;
}

/**
 * Send one notification by Cliq and email to `emails`.
 * With `payload` (outbox) each channel is a retry-safe step; without it (cron jobs) a failing
 * channel is logged so the other channel still goes out.
 */
async function notify(app, ctx, emails, msg, payload) {
  const to = [...new Set(emails.map((e) => String(e).toLowerCase()))];
  if (!to.length) return;
  const sendCliq = async () => cliq.sendDM(app, await recipients(app, to), msg.cliq + joinLine(ctx.booking), cardOf(ctx, msg));
  const sendMail = () => mail.send(app, to, msg.subject, mailBody(ctx, msg.headline, msg.note));
  if (payload) {
    await step(payload, `cliq_${msg.key}`, sendCliq);
    await step(payload, `mail_${msg.key}`, sendMail);
    return;
  }
  for (const [name, fn] of [['cliq', sendCliq], ['mail', sendMail]]) {
    try {
      await fn();
    } catch (err) {
      console.error(`${name} failed (${msg.key})`, ctx.booking.ROWID, err && err.message);
    }
  }
}

// ---- Zoho Calendar / CRM / Meeting sync ----
// Calendar / CRM / Zoho Meeting: a failure is recorded on the outbox item (payload.failed) and logged,
// but never holds back the Cliq and email messages for the booking.
async function ext(payload, name, fn) {
  await step(payload, name, async () => {
    try {
      await fn();
    } catch (err) {
      payload.failed = { ...(payload.failed || {}), [name]: String((err && err.message) || err).slice(0, 300) };
      console.error(`${name} failed`, err && err.message);
    }
  });
}

// Whose Zoho account creates a booking's calendar event / Zoho Meeting: the organizer's own when they
// connected it in the app (they are the organizer and host), otherwise the shared connection.
// The account is remembered (calendar_owner / meeting_owner) so later changes use the same one.
const ownAccount = async (app, email) => {
  try { return await userAuth.accessFor(app, email); } catch (e) { return null; }
};
async function ownerAuth(app, owner) {
  if (!owner) return undefined; // created with the shared connection
  const auth = await ownAccount(app, owner);
  if (!auth) throw new Error(`${owner} disconnected their Zoho account, so this change can't reach their calendar / meeting`);
  return auth;
}
// The account that owns the event is its organizer; everyone else is invited.
const inviteesFor = (emails, owner) => (owner ? emails.filter((e) => e !== owner) : emails);
// Create with the organizer's own account; if that fails (e.g. no Zoho Meeting licence) use the
// shared one so the booking still gets its event / link. Returns { result, owner }.
async function createWithFallback(payload, name, own, ownerEmail, make) {
  if (own) {
    try {
      return { result: await make(own), owner: ownerEmail };
    } catch (err) {
      payload.fallback = { ...(payload.fallback || {}), [name]: String((err && err.message) || err).slice(0, 300) };
      console.error(`${name}: own account failed, using the shared one`, err && err.message);
    }
  }
  return { result: await make(undefined), owner: '' };
}

async function createExternal(app, ctx, payload) {
  const { booking, roomName } = ctx;
  const emails = emailsOf(active(ctx));
  const bookings = app.datastore().table('Bookings');
  const own = await ownAccount(app, booking.organizer_email);
  const owner = own ? booking.organizer_email : '';
  // The meeting link must exist before people are notified, so it can be in the messages.
  if (zmeeting.applies(booking)) {
    await ext(payload, 'zmeeting', async () => {
      const sharedZuid = await zuidOf(app, booking.organizer_email);
      const { result: m, owner: by } = await createWithFallback(payload, 'zmeeting', own, owner,
        (auth) => zmeeting.create(app, booking, roomName, emails, auth ? auth.zuid : sharedZuid, auth));
      await bookings.updateRow({ ROWID: booking.ROWID, meeting_key: m.key, meeting_link: m.link, meeting_owner: by });
      Object.assign(booking, { meeting_key: m.key, meeting_link: m.link, meeting_owner: by });
    });
  }
  // A Zoho Meeting already appears in Zoho Calendar for the host and invitees, so the app adds its
  // own calendar event only when there is no online meeting (or it couldn't be created): one entry each.
  if (calendar.enabled() && !booking.meeting_key) {
    await ext(payload, 'calendar', async () => {
      const { result: ev, owner: by } = await createWithFallback(payload, 'calendar', own, owner,
        (auth) => calendar.createEvent(app, booking, roomName, inviteesFor(emails, auth ? owner : ''), auth));
      await bookings.updateRow({ ROWID: booking.ROWID, calendar_event_id: ev.uid, calendar_etag: ev.etag, calendar_owner: by });
    });
  }
  if (crm.applies(booking)) {
    await ext(payload, 'crm', async () => {
      const id = await crm.createEvent(app, booking, roomName, emails);
      await bookings.updateRow({ ROWID: booking.ROWID, crm_event_id: id });
    });
  }
}

async function updateExternal(app, ctx, payload) {
  const { booking, roomName } = ctx;
  const emails = emailsOf(active(ctx));
  if (calendar.enabled() && booking.calendar_event_id) {
    await ext(payload, 'calendar', async () => {
      const auth = await ownerAuth(app, booking.calendar_owner);
      const ev = await calendar.updateEvent(app, booking, roomName, inviteesFor(emails, booking.calendar_owner), auth);
      await app.datastore().table('Bookings').updateRow({ ROWID: booking.ROWID, calendar_event_id: ev.uid, calendar_etag: ev.etag });
    });
  }
  if (crm.applies(booking) && booking.crm_event_id) await ext(payload, 'crm', () => crm.updateEvent(app, booking, roomName, emails));
  if (zmeeting.applies(booking) && booking.meeting_key) {
    await ext(payload, 'zmeeting', async () => {
      const auth = await ownerAuth(app, booking.meeting_owner);
      await zmeeting.update(app, booking, roomName, emails, auth ? auth.zuid : await zuidOf(app, booking.organizer_email), auth);
    });
  }
}

async function removeExternal(app, booking, payload) {
  const run = payload ? (name, fn) => ext(payload, name, fn) : async (name, fn) => {
    try { await fn(); } catch (err) { console.error(`${name} remove failed`, booking.ROWID, err && err.message); }
  };
  if (calendar.enabled() && booking.calendar_event_id) {
    await run('calendar', async () => calendar.deleteEvent(app, booking, await ownerAuth(app, booking.calendar_owner)));
  }
  if (crm.applies(booking) && booking.crm_event_id) await run('crm', () => crm.deleteEvent(app, booking));
  if (zmeeting.applies(booking) && booking.meeting_key) {
    await run('zmeeting', async () => zmeeting.remove(app, booking, await ownerAuth(app, booking.meeting_owner)));
  }
}

const isClient = (b) => b.meeting_type === 'CLIENT';
const visitorLine = (ctx) => `${ctx.booking.client_name} · ${ctx.roomName} · ${when(ctx.booking)} · host ${ctx.booking.organizer_name} (${active(ctx).length} people)`;

const CANCEL_REASONS = {
  ROOM_DISABLED: (ctx) => `${ctx.roomName} is out of service, so this meeting was cancelled.`,
  ROOM_REMOVED: () => 'This room has been removed, so this meeting was cancelled.',
  ORGANIZER_LEFT: () => 'The organizer has left the organization, so this meeting was cancelled.',
  SERIES_CANCELLED: () => 'The repeating meeting was cancelled.',
};

async function handle(app, item, payload) {
  const ctx = await context(app, item.booking_id);
  if (!ctx) return;
  const { booking, roomName } = ctx;
  const type = isClient(booking) ? `Client meeting with ${booking.client_name}` : 'Internal meeting';
  const line = `*${booking.title}*: ${roomName}, ${when(booking)}\n${type}${booking.purpose ? `. Purpose: ${booking.purpose}` : ''}`;
  const people = active(ctx);
  const everyone = emailsOf(people);
  const coPartners = emailsOf(people.filter((p) => p.role === 'CO_PARTNER'));
  const by = payload.by || payload.cancelled_by || booking.organizer_name;
  const send = (emails, msg) => notify(app, ctx, emails, msg, payload);

  if (item.type === 'BOOKING_CONFIRMED') {
    await createExternal(app, ctx, payload);
    if (!payload.quiet) {
      await send([booking.organizer_email], {
        key: 'organizer',
        title: 'Room booked',
        cliq: `✅ Room booked: ${line} (${people.length} ${people.length === 1 ? 'person' : 'people'})${appLink()}`,
        subject: `Room booked: ${booking.title} (${when(booking)})`,
        headline: `Your booking is confirmed: ${roomName}, ${when(booking)}`,
      });
      await send(coPartners, {
        key: 'partners',
        title: 'Meeting invitation',
        buttons: 'invite',
        cliq: `📅 ${booking.organizer_name} invited you to ${line}\nAccept or decline in the booking app (My meetings).${appLink()}`,
        subject: `Invitation: ${booking.title} (${when(booking)})`,
        headline: `${booking.organizer_name} invited you to a meeting in ${roomName}`,
        note: 'Accept or decline in My meetings. Your time only counts if you accept.',
      });
      if (isClient(booking)) await step(payload, 'reception', () => reception.post(app, `🧑‍💼 Visitor expected: ${visitorLine(ctx)}`));
    }
  }

  if (item.type === 'SERIES_CONFIRMED') {
    const skipped = (payload.skipped || []).map((s) => `${prettyDay(s.date)} (${s.reason})`);
    const dates = (payload.dates || []).map(prettyDay).join(', ');
    await send(everyone, {
      key: 'all',
      title: 'Repeating meeting booked',
      cliq: `🔁 Repeating meeting booked by ${booking.organizer_name}: *${booking.title}* in ${roomName}, ${hm(booking.start_time)}–${hm(booking.end_time)}\n`
        + `Dates: ${dates}${skipped.length ? `\nNot booked: ${skipped.join('; ')}` : ''}`,
      subject: `Repeating meeting: ${booking.title} (${(payload.dates || []).length} dates)`,
      headline: `Repeating meeting booked: ${(payload.dates || []).length} dates in ${roomName}`,
      note: `Dates: ${dates}${skipped.length ? `\nNot booked: ${skipped.join('; ')}` : ''}`,
    });
  }

  if (item.type === 'BOOKING_RESCHEDULED') {
    const f = payload.from || {};
    const fromText = `${f.room_name || roomName}, ${prettyDay(f.date)} ${f.start}–${f.end}`;
    await updateExternal(app, ctx, payload);
    await send(everyone, {
      key: 'all',
      title: 'Meeting time changed',
      rows: [{ Was: `${fromText} IST` }, { Now: `${roomName}, ${when(booking)}` }, { 'Changed by': by }],
      cliq: `🔄 Rescheduled by ${by}: ${line}\n(was ${fromText})`,
      subject: `Moved: ${booking.title} → ${when(booking)}`,
      headline: `Meeting moved by ${by}`,
      note: `Previously: ${fromText}`,
    });
    if (isClient(booking)) await step(payload, 'reception', () => reception.post(app, `🔄 Visit moved: ${visitorLine(ctx)} (was ${fromText})`));
  }

  if (item.type === 'BOOKING_CANCELLED') {
    await removeExternal(app, booking, payload);
    await clearInMeeting(app, ctx);
    if (!payload.quiet) {
      const reason = CANCEL_REASONS[payload.reason] ? CANCEL_REASONS[payload.reason](ctx) : `Cancelled by ${by}.`;
      const alternatives = (payload.suggestions || []).map((s) => `${s.room_name} ${prettyDay(s.date)} ${s.start}–${s.end}`);
      const tip = alternatives.length ? `\nFree alternatives: ${alternatives.join(' | ')}. Rebook in the app.` : '';
      await send(payload.recipients || everyone, {
        key: 'all',
        title: 'Meeting cancelled',
        cliq: `❌ ${reason} ${line}${tip}`,
        subject: `Cancelled: ${booking.title} (${when(booking)})`,
        headline: reason,
        note: `${roomName} is free again for others to book.${tip}`,
      });
      if (isClient(booking)) await step(payload, 'reception', () => reception.post(app, `❌ Visit cancelled: ${visitorLine(ctx)}`));
    }
  }

  if (item.type === 'SERIES_CANCELLED') {
    const dates = (payload.dates || []).map(prettyDay).join(', ');
    await send(emailsOf(ctx.participants), {
      key: 'all',
      title: 'Repeating meeting cancelled',
      cliq: `❌ Repeating meeting cancelled by ${by}: *${booking.title}* in ${roomName}\nCancelled dates: ${dates}`,
      subject: `Cancelled repeating meeting: ${booking.title}`,
      headline: `Repeating meeting cancelled by ${by}`,
      note: `Cancelled dates: ${dates}`,
    });
  }

  if (item.type === 'PARTICIPANTS_CHANGED') {
    const added = payload.added || [];
    const removed = payload.removed || [];
    const change = [added.length && `added ${added.join(', ')}`, removed.length && `removed ${removed.join(', ')}`]
      .filter(Boolean).join('; ');
    await updateExternal(app, ctx, payload);
    await send(added, {
      key: 'added',
      title: 'Meeting invitation',
      buttons: 'invite',
      cliq: `📅 ${booking.organizer_name} added you to ${line}${appLink()}`,
      subject: `Meeting: ${booking.title} (${when(booking)})`,
      headline: `${booking.organizer_name} added you to a meeting in ${roomName}`,
    });
    await send(removed, {
      key: 'removed',
      title: 'Removed from a meeting',
      cliq: `ℹ️ You were removed from ${line}`,
      subject: `Removed from: ${booking.title}`,
      headline: `${booking.organizer_name} removed you from this meeting`,
    });
    await send(everyone.filter((e) => !added.includes(e)), {
      key: 'others',
      title: 'People updated',
      rows: [{ Change: change }],
      cliq: `👥 People updated for ${line}\n${change}. Now ${people.length} people.`,
      subject: `People updated: ${booking.title}`,
      headline: 'The people in this meeting changed',
      note: `${change}.`,
    });
  }

  if (item.type === 'DETAILS_CHANGED') {
    const changes = payload.changes || [];
    const list = changes.map((c) => `${c.label}: ${c.from || '(none)'} → ${c.to || '(none)'}`);
    await updateExternal(app, ctx, payload);
    await send(everyone, {
      key: 'all',
      title: 'Meeting details changed',
      rows: [...changeRows(changes), { 'Changed by': by }],
      cliq: `✏️ Details updated by ${by}: ${line}\n${list.join('\n')}`,
      subject: `Updated: ${booking.title} (${when(booking)})`,
      headline: `Meeting details changed by ${by}`,
      note: list.join('\n'),
    });
  }

  if (item.type === 'REINVITED') {
    await updateExternal(app, ctx, payload);
    await send([payload.email], {
      key: 'reinvited',
      title: 'Meeting invitation',
      buttons: 'invite',
      cliq: `📅 ${by} invited you again to ${line}\nAccept or decline in the booking app (My meetings).${appLink()}`,
      subject: `Invitation (again): ${booking.title} (${when(booking)})`,
      headline: `${by} invited you again to a meeting in ${roomName}`,
      note: 'Accept or decline in My meetings. Your time only counts if you accept.',
    });
  }

  if (item.type === 'INVITE_RESPONSE') {
    // Someone who declined is taken off the calendar event / online meeting.
    if (payload.response === 'DECLINED') {
      await updateExternal(app, ctx, payload);
      await clearInMeeting(app, ctx, payload.email);
    }
    const verb = payload.response === 'ACCEPTED' ? 'accepted' : 'declined';
    await send([booking.organizer_email], {
      key: 'host',
      title: `${payload.name || payload.email} ${payload.response === 'ACCEPTED' ? 'is joining' : 'is not joining'}`,
      cliq: `${payload.response === 'ACCEPTED' ? '👍' : '👎'} ${payload.name || payload.email} ${verb}: ${line}`,
      subject: `${payload.name || payload.email} ${verb}: ${booking.title}`,
      headline: `${payload.name || payload.email} ${verb} your invitation`,
    });
  }

  if (item.type === 'PARTICIPANT_LEFT') {
    await clearInMeeting(app, ctx, payload.email);
    await send([booking.organizer_email], {
      key: 'host',
      title: `${payload.name || payload.email} left the meeting`,
      cliq: `🚪 ${payload.name || payload.email} left *${booking.title}* at ${payload.left_at} IST. The meeting continues.`,
      subject: `${payload.name || payload.email} left: ${booking.title}`,
      headline: `${payload.name || payload.email} left the meeting at ${payload.left_at} IST`,
    });
  }

  if (item.type === 'HOST_CHANGED') {
    const left = payload.left_at ? ` ${payload.from} left at ${payload.left_at} IST.` : '';
    await send(everyone.concat(payload.left_at && payload.from_email ? [payload.from_email] : []), {
      key: 'all',
      title: 'Host changed',
      rows: [{ 'New host': payload.to }, { 'Previous host': payload.from || '' }],
      cliq: `👤 ${payload.to} is now the host of ${line}${left}`,
      subject: `New host: ${payload.to} (${booking.title})`,
      headline: `${payload.to} is now the host`,
      note: left.trim() || `Handed over by ${payload.by || payload.from}.`,
    });
  }

  if (item.type === 'MEETING_EXTENDED') {
    await updateExternal(app, ctx, payload);
    await send(everyone, {
      key: 'all',
      title: 'Meeting extended',
      rows: [{ 'Now ends': `${hm(booking.end_time)} IST` }],
      cliq: `⏩ Extended by ${by}: *${booking.title}* in ${roomName} now ends at ${hm(booking.end_time)}`,
      subject: `Extended until ${hm(booking.end_time)}: ${booking.title}`,
      headline: `Meeting extended by ${by} until ${hm(booking.end_time)}`,
    });
  }

  if (item.type === 'MEETING_ENDED') {
    await updateExternal(app, ctx, payload);
    await clearInMeeting(app, ctx);
    await send(everyone, {
      key: 'all',
      title: 'Meeting ended',
      cliq: `✅ *${booking.title}* was ended at ${payload.ended_at || payload.freed_from} IST by ${by}. ${roomName} is free now.`,
      subject: `Ended: ${booking.title}`,
      headline: `Meeting ended at ${payload.ended_at || payload.freed_from} IST by ${by}`,
      note: `${roomName} is free now for others to book.`,
    });
  }
}

// Only one notifier run sends at a time (the minute cron and on-demand runs can overlap), so no
// message goes out twice. The lock is a Settings row: setting_key is UNIQUE, so one insert wins.
const LOCK_KEY = 'outbox_lock';
const LOCK_STALE_MS = 3 * 60000;

async function takeOutboxLock(app) {
  const settings = app.datastore().table('Settings');
  try {
    return await settings.insertRow({ setting_key: LOCK_KEY, value: String(Date.now()) });
  } catch (e) {
    // Held by another run. Take it over only if that run looks dead.
    const [held] = await q(app, 'Settings', `SELECT ROWID, value FROM Settings WHERE setting_key = '${LOCK_KEY}'`);
    if (!held || Date.now() - Number(held.value) < LOCK_STALE_MS) return null;
    await settings.deleteRow(held.ROWID);
    try { return await settings.insertRow({ setting_key: LOCK_KEY, value: String(Date.now()) }); } catch (e2) { return null; }
  }
}

// ---- Admin alerts ----
// Admins hear in Cliq when a Zoho Calendar / Meeting / CRM step fails, or a message gives up after
// its last try. Retries that may still succeed stay quiet. Who: ALERT_EMAILS, else every
// App Administrator. One message per run; an alert that can't be sent is only logged.
async function alertEmails(app) {
  const listed = String(process.env.ALERT_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (listed.length) return listed;
  const users = await app.userManagement().getAllUsers();
  return users.filter((u) => u.role_details && u.role_details.role_name === 'App Administrator')
    .map((u) => String(u.email_id || '').toLowerCase()).filter(Boolean).sort();
}

const STEP_NAMES = { calendar: 'Zoho Calendar invite', crm: 'Zoho CRM event', meeting: 'Zoho Meeting link' };
const stepName = (key) => STEP_NAMES[Object.keys(STEP_NAMES).find((k) => key.toLowerCase().includes(k))] || key;

async function alertAdmins(app, problems) {
  if (!problems.length) return;
  try {
    const to = await alertEmails(app);
    if (!to.length) return;
    const lines = [];
    for (const p of problems.slice(0, 5)) {
      const ctx = p.booking_id ? await context(app, p.booking_id) : null;
      const what = ctx ? ` for "${ctx.booking.title}" (${ctx.roomName}, ${when(ctx.booking)})` : (p.booking_id ? ` for booking ${p.booking_id}` : '');
      lines.push(`• ${p.what}${what}: ${String(p.error).slice(0, 200)}`);
    }
    if (problems.length > 5) lines.push(`• …and ${problems.length - 5} more`);
    const head = `⚠️ Room booking: ${problems.length === 1 ? 'a problem needs' : `${problems.length} problems need`} a look`;
    const link = process.env.APP_URL ? `\nDetails: ${appHome()}admin/activity` : '';
    await cliq.sendDM(app, await recipients(app, to), `${head}\n${lines.join('\n')}${link}`);
  } catch (err) {
    console.error('admin alert failed', err && err.message);
  }
}

async function processOutbox(app) {
  const [anything] = await q(app, 'NotificationOutbox', "SELECT ROWID FROM NotificationOutbox WHERE status = 'PENDING' LIMIT 1");
  if (!anything) return;
  const lock = await takeOutboxLock(app);
  if (!lock) return; // another run is delivering right now
  const problems = [];
  try {
    // Re-check for messages queued while we were sending (only newer ones, so a failing
    // message is retried on the next run, not five times in a row).
    let after = '0';
    for (let round = 0; round < 5 && after !== null; round += 1) after = await sendPending(app, after, problems);
  } finally {
    await app.datastore().table('Settings').deleteRow(lock.ROWID);
  }
  await alertAdmins(app, problems);
}

/**
 * Send PENDING messages newer than afterRowId; returns the last ROWID handled, or null if none.
 * New integration failures and messages that gave up are added to `problems` for the admin alert.
 */
async function sendPending(app, afterRowId, problems = []) {
  const outbox = app.datastore().table('NotificationOutbox');
  const items = await q(app, 'NotificationOutbox',
    `SELECT * FROM NotificationOutbox WHERE status = 'PENDING' AND ROWID > ${sqlId(afterRowId)} ORDER BY ROWID LIMIT 50`);
  if (!items.length) return null;
  for (const item of items) {
    let payload = {};
    try { payload = JSON.parse(item.payload || '{}'); } catch (e) { payload = {}; }
    const failedBefore = new Set(Object.keys(payload.failed || {}));
    try {
      await handle(app, item, payload);
      await outbox.updateRow({ ROWID: item.ROWID, status: 'DONE', payload: JSON.stringify(payload) });
    } catch (err) {
      const attempts = Number(item.attempts || 0) + 1;
      console.error('notify failed', item.ROWID, item.type, err && err.message);
      if (attempts >= MAX_ATTEMPTS) {
        problems.push({ booking_id: item.booking_id, what: `Messages gave up after ${MAX_ATTEMPTS} tries`, error: (err && err.message) || err });
      }
      await outbox.updateRow({
        ROWID: item.ROWID,
        attempts,
        status: attempts >= MAX_ATTEMPTS ? 'FAILED' : 'PENDING',
        last_error: String((err && err.message) || err).slice(0, 900),
        payload: JSON.stringify(payload),
      });
    }
    for (const [key, error] of Object.entries(payload.failed || {})) {
      if (!failedBefore.has(key)) problems.push({ booking_id: item.booking_id, what: `${stepName(key)} failed`, error });
    }
  }
  return items[items.length - 1].ROWID;
}

// 15 min before start: the organizer is asked "are you using the room?"; participants get a reminder.
async function sendReminders(app, list) {
  const ahead = Number(process.env.REMINDER_MINUTES || 15);
  const releaseAfter = Number(process.env.AUTO_RELEASE_MINUTES || 0);
  const due = list
    ? list.filter((b) => !isTrue(b.reminder_sent) && norm(b.start_time) >= ist() && norm(b.start_time) <= ist(ahead))
    : await q(app, 'Bookings', `SELECT * FROM Bookings WHERE status = 'CONFIRMED' AND reminder_sent = false AND start_time >= '${ist()}' AND start_time <= '${ist(ahead)}'`);
  for (const b of due) {
    try {
      const ctx = await context(app, b.ROWID);
      const at = hm(b.start_time);
      const auto = releaseAfter ? ` If nobody confirms, the room is released automatically ${releaseAfter} min after the start.` : '';
      await notify(app, ctx, [b.organizer_email], {
        key: 'reminder',
        title: 'Your meeting starts soon',
        buttons: 'start',
        cliq: `⏰ *${b.title}* in ${ctx.roomName} starts at ${at}. Are you starting the meeting?\n`
          + `Tap *Yes* to keep the room, or *No* to free it for others.${auto}`,
        subject: `Starts at ${at}: are you using ${ctx.roomName}?`,
        headline: `Your meeting starts at ${at}. Are you using the room?`,
        note: `Open My meetings and press "Yes, I'm using it", or "No, free the room" so others can book it.${auto}`,
      });
      await notify(app, ctx, emailsOf(active(ctx).filter((p) => p.role === 'CO_PARTNER')), {
        key: 'reminder',
        title: 'Meeting reminder',
        cliq: `⏰ Starts at ${at}: *${b.title}* in ${ctx.roomName}. You can confirm the room is in use from My meetings.`,
        subject: `Reminder: ${b.title} starts at ${at}`,
        headline: `Reminder: your meeting starts at ${at} in ${ctx.roomName}`,
      });
      await app.datastore().table('Bookings').updateRow({ ROWID: b.ROWID, reminder_sent: true });
    } catch (err) {
      console.error('reminder failed', b.ROWID, err && err.message);
    }
  }
}

// Nobody confirmed the room within AUTO_RELEASE_MINUTES after the start: free it for others and
// tell everyone in the meeting. Released meetings don't count in time reports.
const plusMin = (stamp, m) => new Date(Date.parse(`${norm(stamp).replace(' ', 'T')}Z`) + m * 60000).toISOString().slice(11, 16);

async function confirmStart(app, list) {
  const releaseAfter = Number(process.env.AUTO_RELEASE_MINUTES || 15);
  const every = Number(process.env.CONFIRM_EVERY_MINUTES || 5);
  const now = ist();
  const running = list
    ? list.filter((b) => !isTrue(b.checked_in) && norm(b.start_time) <= now && norm(b.start_time) > ist(-releaseAfter))
    : await q(app, 'Bookings', `SELECT * FROM Bookings WHERE status = 'CONFIRMED' AND checked_in = false AND start_time <= '${now}' AND start_time > '${ist(-releaseAfter)}'`);
  for (const b of running) {
    if (b.confirm_nag_at && norm(b.confirm_nag_at) > ist(-every)) continue;
    try {
      const ctx = await context(app, b.ROWID);
      const start = hm(b.start_time);
      const releaseAt = plusMin(b.start_time, releaseAfter);
      await notify(app, ctx, [b.organizer_email], {
        key: 'start_confirm',
        title: 'Is your meeting running?',
        buttons: 'start',
        cliq: `⏳ *${b.title}* in ${ctx.roomName} started at ${start}. Are you in the meeting? Your time counts from ${start}.\n`
          + `Tap *Yes* to keep the room, or *No* to free it. With no answer, the room is released at ${releaseAt}.`,
        subject: `Please confirm: is "${b.title}" running? (started ${start} IST)`,
        headline: `Your meeting started at ${start}. Are you in the meeting?`,
        note: `Your time counts from ${start}. Confirm in the booking app (My meetings), or free the room. With no answer, the room is released at ${releaseAt} IST.`,
      });
      await app.datastore().table('Bookings').updateRow({ ROWID: b.ROWID, confirm_nag_at: now });
    } catch (err) {
      console.error('start confirm failed', b.ROWID, err && err.message);
    }
  }
}

async function releaseUnconfirmed(app, list) {
  const after = Number(process.env.AUTO_RELEASE_MINUTES || 0);
  if (!after) return;
  const stale = list
    ? list.filter((b) => !isTrue(b.checked_in) && norm(b.start_time) <= ist(-after) && norm(b.end_time) > ist())
    : await q(app, 'Bookings', `SELECT * FROM Bookings WHERE status = 'CONFIRMED' AND checked_in = false AND start_time <= '${ist(-after)}' AND end_time > '${ist()}'`);
  for (const b of stale) {
    try {
      const ctx = await context(app, b.ROWID);
      const everyone = emailsOf(active(ctx));
      const slots = await q(app, 'BookingSlots', `SELECT ROWID FROM BookingSlots WHERE booking_id = ${sqlId(b.ROWID)}`);
      for (const s of slots) await app.datastore().table('BookingSlots').deleteRow(s.ROWID);
      await app.datastore().table('Bookings').updateRow({ ROWID: b.ROWID, status: 'RELEASED', cancel_reason: 'NOT_CONFIRMED' });
      const keep = ctx.participants.filter((p) => p.status !== 'DECLINED'); // declined answers stay as they are
      if (keep.length) {
        await app.datastore().table('BookingParticipants')
          .updateRows(keep.map((p) => ({ ROWID: p.ROWID, status: 'CANCELLED' })));
      }
      await app.datastore().table('AuditLog').insertRow({
        booking_id: String(b.ROWID), action: 'AUTO_RELEASED', actor_email: 'system', actor_via: 'system', details: '{}', at: ist(),
      }).catch(() => {});
      await removeExternal(app, b);
      await clearInMeeting(app, ctx);
      await notify(app, ctx, everyone, {
        key: 'released',
        title: 'Room released',
        cliq: `🔓 *${b.title}* in ${ctx.roomName} was not confirmed within ${after} min of the start, so the room has been released for others.`,
        subject: `Room released: ${b.title}`,
        headline: `Nobody confirmed this meeting, so ${ctx.roomName} was released`,
        note: `The booking was not confirmed within ${after} minutes of the start. Book again if you still need the room.`,
      });
    } catch (err) {
      console.error('auto-release failed', b.ROWID, err && err.message);
    }
  }
}

// Meeting about to end: ask the organizer whether it is still running. Each extension moves
// end_time by 15 min, so while a meeting keeps running over they are asked every 15 min.
// Participants hear about the outcome (extended / ended) through the outbox messages.
async function promptMeetingEnd(app, list) {
  const ahead = Number(process.env.END_PROMPT_MINUTES || 5);
  const ending = list
    ? list.filter((b) => norm(b.end_time) > ist() && norm(b.end_time) <= ist(ahead) && norm(b.start_time) <= ist())
    : await q(app, 'Bookings', `SELECT * FROM Bookings WHERE status = 'CONFIRMED' AND end_time > '${ist()}' AND end_time <= '${ist(ahead)}' AND start_time <= '${ist()}'`);
  for (const b of ending) {
    const end = norm(b.end_time);
    if (norm(b.end_prompt_for) === end) continue;
    try {
      const ctx = await context(app, b.ROWID);
      await notify(app, ctx, [b.organizer_email], {
        key: 'end_prompt',
        title: 'Is your meeting still going?',
        buttons: 'end',
        cliq: `⏳ *${b.title}* in ${ctx.roomName} ends at ${hm(end)}. Is the meeting still going?\n`
          + 'Extend it by 15 min, or end it to free the room for others.',
        subject: `Ends at ${hm(end)}: still using ${ctx.roomName}?`,
        headline: `Your meeting ends at ${hm(end)}. Is it still going?`,
        note: 'Open My meetings to extend by 15 minutes, or end it so others can book the room.',
      });
      await app.datastore().table('Bookings').updateRow({ ROWID: b.ROWID, end_prompt_for: end });
    } catch (err) {
      console.error('end prompt failed', b.ROWID, err && err.message);
    }
  }
}

// Meetings running now: show "In a meeting: <room> until <end>" in Cliq. Set once per end time, so an
// extension moves it; it clears itself at the end. A failure (e.g. the person connected before the
// Cliq permission existed) is logged and not retried for that end time.
async function showInMeeting(app, list) {
  if (!cliqStatus.enabled()) return;
  const now = ist();
  for (const b of list.filter((x) => norm(x.start_time) <= now && norm(x.end_time) > now)) {
    const end = norm(b.end_time);
    const ctx = await context(app, b.ROWID);
    if (!ctx) continue;
    for (const p of ctx.participants.filter((x) => inMeeting(x) && norm(x.cliq_status_until) !== end)) {
      let shown = false;
      try {
        shown = await cliqStatus.set(app, p.user_email, `In a meeting: ${ctx.roomName} until ${hm(end)}`, epochOf(end));
      } catch (err) {
        shown = true;
        console.error('cliq status failed', p.user_email, err && err.message);
      }
      if (shown) await app.datastore().table('BookingParticipants').updateRow({ ROWID: p.ROWID, cliq_status_until: end });
    }
  }
}

// Once a day (from RECEPTION_DIGEST_TIME, default 08:30): today's client visitors to the reception channel.
async function receptionDigest(app) {
  if (!reception.enabled()) return;
  const now = ist();
  const today = now.slice(0, 10);
  if (now.slice(11, 16) < (process.env.RECEPTION_DIGEST_TIME || '08:30')) return;
  const settings = app.datastore().table('Settings');
  const [mark] = await q(app, 'Settings', "SELECT * FROM Settings WHERE setting_key = 'reception_digest_date'");
  if (mark && mark.value === today) return;
  const visits = (await q(app, 'Bookings', `SELECT * FROM Bookings WHERE status = 'CONFIRMED' AND meeting_type = 'CLIENT' AND start_time >= '${today} 00:00:00' AND start_time <= '${today} 23:59:59'`))
    .sort((a, b) => norm(a.start_time).localeCompare(norm(b.start_time)));
  const lines = [];
  for (const v of visits) lines.push(`• ${visitorLine(await context(app, v.ROWID))}`);
  await reception.post(app, visits.length
    ? `🗓️ Client visitors today (${visits.length}):\n${lines.join('\n')}`
    : '🗓️ No client visits booked for today.');
  if (mark) await settings.updateRow({ ROWID: mark.ROWID, value: today });
  else await settings.insertRow({ setting_key: 'reception_digest_date', value: today });
}

async function releaseStalePending(app) {
  const stale = await q(app, 'Bookings', `SELECT ROWID FROM Bookings WHERE status = 'PENDING' AND start_time >= '${ist(-24 * 60)}' AND created_ms < ${Date.now() - STALE_PENDING_MS}`);
  for (const b of stale) {
    const slots = await q(app, 'BookingSlots', `SELECT ROWID FROM BookingSlots WHERE booking_id = ${sqlId(b.ROWID)}`);
    for (const s of slots) await app.datastore().table('BookingSlots').deleteRow(s.ROWID);
    await app.datastore().table('Bookings').deleteRow(b.ROWID);
  }
}

// Catalyst's free tier limits Data Store reads: an idle run costs two reads (outbox + one window
// of meetings that start soon or are running). Stuck pending bookings are checked every 15 minutes.
async function runAll(app) {
  const ahead = Math.max(Number(process.env.REMINDER_MINUTES || 15), Number(process.env.END_PROMPT_MINUTES || 5));
  const safe = async (name, fn) => { try { await fn(); } catch (err) { console.error(`${name} failed`, err && err.message); } };
  await safe('outbox', () => processOutbox(app));
  let list = [];
  await safe('window', async () => {
    list = await q(app, 'Bookings', `SELECT * FROM Bookings WHERE status = 'CONFIRMED' AND start_time >= '${ist(-12 * 60)}' AND start_time <= '${ist(ahead)}' AND end_time > '${ist()}'`);
  });
  if (list.length) {
    await safe('reminders', () => sendReminders(app, list));
    await safe('start-confirm', () => confirmStart(app, list));
    await safe('end-prompt', () => promptMeetingEnd(app, list));
    await safe('auto-release', () => releaseUnconfirmed(app, list));
    await safe('cliq-status', () => showInMeeting(app, list.filter((b) => b.status === 'CONFIRMED')));
  }
  await safe('reception-digest', () => receptionDigest(app));
  await safe('backup', async () => {
    try {
      await backup.run(app);
    } catch (err) {
      await alertAdmins(app, [{ what: 'Nightly backup failed', error: (err && err.message) || err }]);
      throw err;
    }
  });
  if (new Date(Date.now()).getUTCMinutes() % 15 < 5) await safe('cleanup', () => releaseStalePending(app));
}

module.exports = async (cronDetails, context) => {
  await runAll(require('./nosqlStore').dataBackend(catalyst.initialize(context)));
  context.closeWithSuccess();
};

// exposed for tests
Object.assign(module.exports, {
  handle, receptionDigest, releaseUnconfirmed, processOutbox, confirmStart, runAll,
});
