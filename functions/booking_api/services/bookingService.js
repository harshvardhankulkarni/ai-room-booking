const crypto = require('crypto');
const cfg = require('../lib/config');
const {
  HttpError, badRequest, forbidden, notFound,
} = require('../lib/errors');
const {
  esc, query, selectAll, table, isDuplicateError, sqlId,
} = require('../lib/db');
const {
  stamp, normalizeStamp, nowIST, isValidDate, slotKeys, addMinutes, toMinutes, fromMinutes,
} = require('../lib/time');
const {
  validateBookingTime, normalizeParticipants, validateTitle, validateMeetingInfo, validateOnline,
} = require('../lib/validate');
const policy = require('../lib/policy');
const { audit } = require('../lib/audit');
const { enqueue } = require('../lib/outbox');
const { getRoom, listRooms } = require('./roomService');
const { userMap } = require('./userService');
const suggest = require('./suggestService');

const hhmm = (s) => normalizeStamp(s).slice(11, 16);
const bool = (v) => v === true || v === 'true';
const SYSTEM = { email: 'system', name: 'System', isAdmin: true, via: 'system' };
const jsonList = (v) => { try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } };

function toBooking(b, participants = [], roomsById = new Map()) {
  return {
    id: b.ROWID,
    room_id: b.room_id,
    room_name: (roomsById.get(String(b.room_id)) || {}).name || '',
    title: b.title,
    meeting_type: b.meeting_type || 'INTERNAL',
    client_name: b.client_name || '',
    crm_account_id: b.crm_account_id || '',
    purpose: b.purpose || '',
    organizer_email: b.organizer_email,
    organizer_name: b.organizer_name,
    date: normalizeStamp(b.start_time).slice(0, 10),
    start: hhmm(b.start_time),
    end: hhmm(b.end_time),
    duration_minutes: Number(b.duration_minutes),
    headcount: Number(b.headcount),
    status: b.status,
    cancel_reason: b.cancel_reason || '',
    checked_in: bool(b.checked_in),
    ended_at: b.ended_at ? normalizeStamp(b.ended_at).slice(11, 16) : '',
    series_id: b.series_id || '',
    is_hybrid: bool(b.is_hybrid),
    online_mode: b.online_mode || (bool(b.is_hybrid) ? 'ZOHO' : 'NONE'),
    meeting_link: b.meeting_link || '',
    cohosts: jsonList(b.meeting_cohosts),
    guests: jsonList(b.meeting_guests),
    participants: participants
      .filter((p) => String(p.booking_id) === String(b.ROWID))
      .filter((p) => p.status !== 'DECLINED')
      .map((p) => ({
        email: p.user_email,
        name: p.user_name || p.user_email,
        role: p.role,
        response: p.response || 'ACCEPTED',
        left_at: p.left_at ? normalizeStamp(p.left_at).slice(11, 16) : '',
      })),
    declined: declinedOf(b, participants),
  };
}

// People who said no (and aren't back in the meeting): the host can re-invite them.
function declinedOf(b, participants) {
  const mine = participants.filter((p) => String(p.booking_id) === String(b.ROWID));
  const active = new Set(mine.filter((p) => p.status === 'CONFIRMED').map((p) => p.user_email));
  const seen = new Set();
  return mine
    .filter((p) => p.status === 'DECLINED' && !active.has(p.user_email) && !seen.has(p.user_email) && seen.add(p.user_email))
    .map((p) => ({ email: p.user_email, name: p.user_name || p.user_email }));
}

async function roomsMap(app) {
  return new Map((await listRooms(app, { includeDeleted: true })).map((r) => [String(r.id), r]));
}

async function byIds(app, tableName, column, ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50).map(sqlId).join(',');
    out.push(...(await query(app, tableName, `SELECT * FROM ${tableName} WHERE ${column} IN (${chunk})`)));
  }
  return out;
}

async function loadBooking(app, id) {
  const rows = await query(app, 'Bookings', `SELECT * FROM Bookings WHERE ROWID = ${sqlId(id)}`);
  if (!rows.length) throw notFound('Booking not found');
  return rows[0];
}

const participantsOf = (app, id) => query(app, 'BookingParticipants', `SELECT * FROM BookingParticipants WHERE booking_id = ${sqlId(id)}`);

async function resolveParticipants(app, emails) {
  const users = await userMap(app);
  const unknown = emails.filter((e) => !users.has(e));
  if (unknown.length) throw badRequest(`Not active organization users: ${unknown.join(', ')}`);
  return emails.map((e) => users.get(e));
}

function participantRow(booking, email, name, role) {
  return {
    booking_id: booking.ROWID,
    room_id: booking.room_id,
    user_email: email,
    user_name: name,
    role,
    meeting_type: booking.meeting_type || 'INTERNAL',
    client_name: booking.client_name || '',
    start_time: normalizeStamp(booking.start_time),
    end_time: normalizeStamp(booking.end_time),
    duration_minutes: Number(booking.duration_minutes),
    status: 'CONFIRMED',
    // The host is in by definition; everyone else decides for themselves.
    response: role === 'ORGANIZER' ? 'ACCEPTED' : 'INVITED',
    left_at: null, // datetime column: empty means null, never '' (Catalyst rejects '')
  };
}

async function deleteSlots(app, bookingId) {
  const slots = await query(app, 'BookingSlots', `SELECT ROWID FROM BookingSlots WHERE booking_id = ${sqlId(bookingId)}`);
  for (const s of slots) await table(app, 'BookingSlots').deleteRow(s.ROWID);
}

/** Undo a booking that failed before it was confirmed: its locks, participant rows and the booking itself. */
async function rollbackBooking(app, bookingId) {
  await deleteSlots(app, bookingId);
  for (const p of await participantsOf(app, bookingId)) await table(app, 'BookingParticipants').deleteRow(p.ROWID);
  await table(app, 'Bookings').deleteRow(bookingId);
}

/** People already in another meeting overlapping [start, end) — first clash or null. */
async function findPeopleClash(app, emails, startStamp, endStamp, excludeBookingId = '') {
  const date = startStamp.slice(0, 10);
  const rows = await selectAll(
    app, 'BookingParticipants',
    `status = 'CONFIRMED' AND start_time >= '${date} 00:00:00' AND start_time <= '${date} 23:59:59'`,
  );
  // Someone who left early (or a meeting ended early) is free from the 15-min slot they left in,
  // matching the slot locks that were released at that moment.
  const freeFrom = (end) => {
    const e = normalizeStamp(end);
    const m = toMinutes(e.slice(11, 16));
    return `${e.slice(0, 11)}${fromMinutes(Math.floor(m / cfg.SLOT_MINUTES) * cfg.SLOT_MINUTES)}:00`;
  };
  const clash = rows.find((p) => emails.includes(p.user_email)
    && String(p.booking_id) !== String(excludeBookingId)
    && normalizeStamp(p.start_time) < endStamp && freeFrom(p.end_time) > startStamp);
  if (!clash) return null;
  const [other] = await query(app, 'Bookings', `SELECT * FROM Bookings WHERE ROWID = ${sqlId(clash.booking_id)}`);
  return { clash, what: other ? `"${other.title}" ${hhmm(other.start_time)}–${hhmm(other.end_time)}` : 'another meeting at this time' };
}

// A person can't be in two meetings at once (in any room).
async function assertPeopleFree(app, organizerEmail, emails, startStamp, endStamp, excludeBookingId = '') {
  const found = await findPeopleClash(app, emails, startStamp, endStamp, excludeBookingId);
  if (!found) return;
  throw new HttpError(409, found.clash.user_email === organizerEmail
    ? `You already have ${found.what}. One person can't be in two meetings at the same time.`
    : `${found.clash.user_name || found.clash.user_email} is already in ${found.what}.`);
}

async function slotHolder(app, key) {
  const slot = await query(app, 'BookingSlots', `SELECT booking_id FROM BookingSlots WHERE slot_key = '${esc(key)}'`);
  if (!slot.length) return null;
  const rows = await query(app, 'Bookings', `SELECT * FROM Bookings WHERE ROWID = ${sqlId(slot[0].booking_id)}`);
  return rows[0] || null;
}

/**
 * Take every slot in `keys` for this booking (the UNIQUE slot_key is the lock).
 * On a clash, gives back the slots it just took and throws 409.
 */
async function lockSlots(app, booking, roomId, roomName, keys) {
  const taken = [];
  for (const key of keys) {
    try {
      taken.push((await table(app, 'BookingSlots').insertRow({ booking_id: booking.ROWID, room_id: roomId, slot_key: key })).ROWID);
    } catch (err) {
      for (const id of taken) await table(app, 'BookingSlots').deleteRow(id);
      if (!isDuplicateError(err)) throw err;
      const holder = await slotHolder(app, key);
      throw new HttpError(409, holder
        ? `${roomName} is already allocated ${hhmm(holder.start_time)}–${hhmm(holder.end_time)} to ${holder.organizer_name} ("${holder.title}")`
        : `${roomName} was just booked for this time. Please pick another slot.`);
    }
  }
}

// Person locks: one row per person per 15-min slot in the same UNIQUE slot_key column, so the
// database itself refuses a second meeting for the same person at the same time (any room).
// Key "p{hash}_{YYYYMMDD}_{HHmm}": a short email hash keeps it within the column length.
const personKey = (email) => `p${crypto.createHash('sha1').update(email).digest('hex').slice(0, 16)}`;

const personSlotKeys = (email, date, startMin, endMin) => slotKeys(personKey(email), date, startMin, endMin, cfg.SLOT_MINUTES);

async function lockPeople(app, booking, people, date, startMin, endMin, held = new Set()) {
  const taken = [];
  for (const { email, name } of people) {
    for (const key of personSlotKeys(email, date, startMin, endMin)) {
      if (held.has(key)) continue;
      try {
        taken.push((await table(app, 'BookingSlots').insertRow({ booking_id: booking.ROWID, room_id: 0, slot_key: key })).ROWID);
      } catch (err) {
        for (const id of taken) await table(app, 'BookingSlots').deleteRow(id);
        if (!isDuplicateError(err)) throw err;
        const holder = await slotHolder(app, key);
        const what = holder ? `"${holder.title}" ${hhmm(holder.start_time)}–${hhmm(holder.end_time)}` : 'another meeting at this time';
        throw new HttpError(409, email === booking.organizer_email
          ? `You already have ${what}. One person can't be in two meetings at the same time.`
          : `${name || email} is already in ${what}.`);
      }
    }
  }
}

function clientFields(body, meeting) {
  return {
    crm_account_id: meeting.meeting_type === 'CLIENT' ? String(body.crm_account_id || '').replace(/[^0-9]/g, '').slice(0, 30) : '',
  };
}

/**
 * Conflict-proof create. BookingSlots.slot_key is UNIQUE, so for any 15-min slot of a room
 * the Data Store accepts exactly one row; concurrent requests for overlapping time lose with 409.
 * opts.series_id / opts.quiet are used by recurring bookings (one summary message for the series).
 */
async function createBooking(app, user, body, opts = {}) {
  const title = validateTitle(body.title);
  const meeting = validateMeetingInfo(body);
  const { startMin, endMin } = validateBookingTime(body);
  const { date } = body;
  await policy.assertWorkingDay(app, date);
  const room = await getRoom(app, body.room_id);
  if (!room.is_active) throw badRequest('This room is not available for booking');
  const coEmails = normalizeParticipants(body.participants, user.email, room.max_people);
  const coUsers = await resolveParticipants(app, coEmails);
  const online = validateOnline(body, user.email, coEmails);
  await policy.assertWithinLimits(app, user, date, endMin - startMin);
  await assertPeopleFree(app, user.email, [user.email, ...coEmails], stamp(date, startMin), stamp(date, endMin));

  const booking = await table(app, 'Bookings').insertRow({
    room_id: room.id,
    title,
    ...meeting,
    ...clientFields(body, meeting),
    ...online,
    organizer_email: user.email,
    organizer_name: user.name,
    start_time: stamp(date, startMin),
    end_time: stamp(date, endMin),
    duration_minutes: endMin - startMin,
    headcount: coEmails.length + 1,
    status: 'PENDING',
    created_ms: Date.now(),
    reminder_sent: false,
    end_prompt_for: '',
    series_id: opts.series_id || '',
    // Booking a slot that has already started means you're in the room now.
    checked_in: stamp(date, startMin) <= nowIST().stamp,
  });
  const rows = [
    participantRow(booking, user.email, user.name, 'ORGANIZER'),
    ...coUsers.map((u) => participantRow(booking, u.email, u.name, 'CO_PARTNER')),
  ];
  let confirmed;
  try {
    await lockSlots(app, booking, room.id, room.name, slotKeys(room.id, date, startMin, endMin, cfg.SLOT_MINUTES));
    await lockPeople(app, booking, [{ email: user.email, name: user.name }, ...coUsers], date, startMin, endMin);
    await table(app, 'BookingParticipants').insertRows(rows);
    confirmed = await table(app, 'Bookings').updateRow({ ROWID: booking.ROWID, status: 'CONFIRMED' });
  } catch (err) {
    // Any failure before the booking is confirmed undoes it, so it never holds the slot.
    await rollbackBooking(app, booking.ROWID);
    throw err;
  }
  await enqueue(app, 'BOOKING_CONFIRMED', booking.ROWID, opts.quiet ? { quiet: true } : {});
  await audit(app, user, 'BOOKED', booking.ROWID, {
    room: room.name, date, start: fromMinutes(startMin), end: fromMinutes(endMin), people: rows.length, series_id: opts.series_id || undefined,
  });
  return toBooking({ ...booking, ...confirmed }, rows, new Map([[String(room.id), room]]));
}

/** Weekly / daily repeating booking. Free dates are booked; busy or closed dates are reported with alternatives. */
async function createSeries(app, user, body) {
  validateTitle(body.title);
  validateMeetingInfo(body);
  validateOnline(body, user.email, normalizeParticipants(body.participants, user.email));
  const repeat = body.repeat || {};
  const frequency = String(repeat.frequency || '').toUpperCase();
  const count = Number(repeat.count);
  if (!['DAILY', 'WEEKLY'].includes(frequency)) throw badRequest('Repeat must be DAILY or WEEKLY');
  if (!Number.isInteger(count) || count < 2 || count > cfg.MAX_SERIES) throw badRequest(`Repeat count must be 2–${cfg.MAX_SERIES}`);
  if (!isValidDate(body.date)) throw badRequest('Invalid date');

  let dates;
  if (frequency === 'WEEKLY') {
    dates = Array.from({ length: count }, (_, i) => addMinutes(`${body.date} 00:00:00`, i * 7 * 24 * 60).slice(0, 10));
  } else {
    const horizon = addMinutes(`${body.date} 00:00:00`, (count * 3 + 7) * 24 * 60).slice(0, 10);
    dates = (await policy.workingDays(app, body.date, horizon)).slice(0, count);
  }
  const seriesId = `S${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
  const created = [];
  const skipped = [];
  for (const date of dates) {
    try {
      created.push(await createBooking(app, user, { ...body, date }, { series_id: seriesId, quiet: true }));
    } catch (err) {
      if (!(err instanceof HttpError) || ![400, 409].includes(err.status)) throw err;
      skipped.push({ date, reason: err.message, suggestions: err.status === 409 ? await suggest.suggestFor(app, user, { ...body, date }) : [] });
    }
  }
  if (created.length) {
    await enqueue(app, 'SERIES_CONFIRMED', created[0].id, {
      series_id: seriesId,
      dates: created.map((b) => b.date),
      skipped: skipped.map((s) => ({ date: s.date, reason: s.reason })),
    });
  }
  return {
    series_id: seriesId, frequency, created, skipped,
  };
}

async function availability(app, date) {
  if (!isValidDate(date)) throw badRequest('Invalid date');
  const range = `start_time >= '${date} 00:00:00' AND start_time <= '${date} 23:59:59'`;
  const [bookings, participants, rooms, closed] = await Promise.all([
    selectAll(app, 'Bookings', `status = 'CONFIRMED' AND ${range}`),
    selectAll(app, 'BookingParticipants', `status = 'CONFIRMED' AND ${range}`),
    listRooms(app),
    policy.closedReason(app, date),
  ]);
  const rmap = new Map(rooms.map((r) => [String(r.id), r]));
  return {
    date,
    closed,
    office_start: cfg.OFFICE_START,
    office_end: cfg.OFFICE_END,
    slot_minutes: cfg.SLOT_MINUTES,
    min_duration: cfg.MIN_DURATION,
    max_duration: cfg.MAX_DURATION,
    max_people: cfg.MAX_PEOPLE,
    max_series: cfg.MAX_SERIES,
    now: nowIST(),
    rooms,
    bookings: bookings.map((b) => toBooking(b, participants, rmap)),
  };
}

/** Week (or any range up to 14 days) overview: per day open/closed + all confirmed bookings. */
async function availabilityRange(app, from, days = 7) {
  if (!isValidDate(from)) throw badRequest('Invalid date');
  const n = Math.min(Math.max(Number(days) || 7, 1), 14);
  const to = addMinutes(`${from} 00:00:00`, (n - 1) * 24 * 60).slice(0, 10);
  const range = `start_time >= '${from} 00:00:00' AND start_time <= '${to} 23:59:59'`;
  const [bookings, rooms] = await Promise.all([
    selectAll(app, 'Bookings', `status = 'CONFIRMED' AND ${range}`),
    listRooms(app),
  ]);
  const rmap = new Map(rooms.map((r) => [String(r.id), r]));
  const dayList = [];
  for (let i = 0; i < n; i += 1) {
    const date = addMinutes(`${from} 00:00:00`, i * 24 * 60).slice(0, 10);
    dayList.push({ date, closed: await policy.closedReason(app, date) });
  }
  return {
    from, to, office_start: cfg.OFFICE_START, office_end: cfg.OFFICE_END, now: nowIST(), rooms, days: dayList,
    bookings: bookings.map((b) => toBooking(b, [], rmap)),
  };
}

/** Everything I organize or attend: upcoming + the last 30 days, including cancelled/released history. */
async function myBookings(app, user) {
  const since = addMinutes(nowIST().stamp, -30 * 24 * 60);
  const mine = await selectAll(app, 'BookingParticipants', `user_email = '${esc(user.email)}' AND end_time >= '${since}'`);
  const ids = [...new Set(mine.filter((p) => p.status !== 'DECLINED').map((p) => p.booking_id))];
  if (!ids.length) return [];
  const [bookings, participants, rmap] = await Promise.all([
    byIds(app, 'Bookings', 'ROWID', ids),
    byIds(app, 'BookingParticipants', 'booking_id', ids),
    roomsMap(app),
  ]);
  return bookings
    .filter((b) => ['CONFIRMED', 'CANCELLED', 'RELEASED'].includes(b.status))
    .map((b) => toBooking(b, participants, rmap))
    .sort((a, b) => `${a.date}${a.start}`.localeCompare(`${b.date}${b.start}`));
}

function assertCanModify(user, booking) {
  if (booking.status !== 'CONFIRMED') throw badRequest('Booking is not active');
  if (booking.organizer_email !== user.email && !user.isAdmin) throw forbidden('Only the organizer or an admin can change this booking');
  if (normalizeStamp(booking.end_time) <= nowIST().stamp) throw badRequest('This meeting has already ended');
}

const slotMinute = (key) => Number(key.slice(-4, -2)) * 60 + Number(key.slice(-2));

// Move a booking's end time (extend / end early) and keep participant rows in sync for reports.
async function retime(app, booking, newEndMin, extra = {}) {
  const date = normalizeStamp(booking.start_time).slice(0, 10);
  const end = stamp(date, newEndMin);
  const duration = newEndMin - toMinutes(hhmm(booking.start_time));
  await table(app, 'Bookings').updateRow({
    ROWID: booking.ROWID, end_time: end, duration_minutes: duration, ...extra,
  });
  const parts = (await query(app, 'BookingParticipants',
    `SELECT * FROM BookingParticipants WHERE booking_id = ${sqlId(booking.ROWID)} AND status = 'CONFIRMED'`))
    .filter((p) => !p.left_at);
  if (parts.length) {
    await table(app, 'BookingParticipants').updateRows(parts.map((p) => ({ ROWID: p.ROWID, end_time: end, duration_minutes: duration })));
  }
  return {
    ...booking, end_time: end, duration_minutes: duration, ...extra,
  };
}

/**
 * Change room / date / time of a meeting that hasn't started. New slots are locked first,
 * then the old ones released, so the organizer never loses the original time on a clash.
 */
async function reschedule(app, user, id, body) {
  const booking = await loadBooking(app, id);
  assertCanModify(user, booking);
  if (normalizeStamp(booking.start_time) <= nowIST().stamp) {
    throw badRequest('This meeting has already started. Use Extend or End now instead.');
  }
  const oldDate = normalizeStamp(booking.start_time).slice(0, 10);
  const date = body.date || oldDate;
  const start = body.start || hhmm(booking.start_time);
  const duration = Number(body.duration_minutes || booking.duration_minutes);
  const { startMin, endMin } = validateBookingTime({ date, start, duration_minutes: duration });
  await policy.assertWorkingDay(app, date);
  const room = await getRoom(app, body.room_id || booking.room_id);
  if (!room.is_active) throw badRequest('This room is not available for booking');
  const parts = (await participantsOf(app, id)).filter((p) => p.status === 'CONFIRMED');
  if (parts.length > room.max_people) throw badRequest(`${room.name} fits at most ${room.max_people} people (this meeting has ${parts.length})`);
  // Fair-use limits are the organizer's (admins acting on someone's booking are exempt).
  const limitUser = user.isAdmin ? user : { email: booking.organizer_email, isAdmin: false };
  await policy.assertWithinLimits(app, limitUser, date, endMin - startMin, booking.ROWID);
  await assertPeopleFree(app, booking.organizer_email, parts.map((p) => p.user_email), stamp(date, startMin), stamp(date, endMin), booking.ROWID);

  const oldSlots = await query(app, 'BookingSlots', `SELECT * FROM BookingSlots WHERE booking_id = ${sqlId(id)}`);
  const held = new Set(oldSlots.map((s) => s.slot_key));
  const roomKeys = slotKeys(room.id, date, startMin, endMin, cfg.SLOT_MINUTES);
  const people = parts.map((p) => ({ email: p.user_email, name: p.user_name }));
  const wanted = new Set([...roomKeys, ...people.flatMap((p) => personSlotKeys(p.email, date, startMin, endMin))]);
  await lockSlots(app, booking, room.id, room.name, roomKeys.filter((k) => !held.has(k)));
  try {
    await lockPeople(app, booking, people, date, startMin, endMin, held);
  } catch (err) {
    // Give back the new room slots taken above; the original time stays untouched.
    const now = await query(app, 'BookingSlots', `SELECT * FROM BookingSlots WHERE booking_id = ${sqlId(id)}`);
    for (const x of now) if (!held.has(x.slot_key)) await table(app, 'BookingSlots').deleteRow(x.ROWID);
    throw err;
  }
  for (const x of oldSlots) {
    if (!wanted.has(x.slot_key)) await table(app, 'BookingSlots').deleteRow(x.ROWID);
  }

  const before = {
    room_id: booking.room_id, date: oldDate, start: hhmm(booking.start_time), end: hhmm(booking.end_time),
  };
  const changes = {
    room_id: room.id,
    start_time: stamp(date, startMin),
    end_time: stamp(date, endMin),
    duration_minutes: endMin - startMin,
    reminder_sent: false,
    end_prompt_for: '',
    checked_in: false,
  };
  await table(app, 'Bookings').updateRow({ ROWID: booking.ROWID, ...changes });
  if (parts.length) {
    await table(app, 'BookingParticipants').updateRows(parts.map((p) => ({
      ROWID: p.ROWID, room_id: room.id, start_time: changes.start_time, end_time: changes.end_time, duration_minutes: changes.duration_minutes,
    })));
  }
  const rmap = await roomsMap(app);
  const fromRoom = (rmap.get(String(before.room_id)) || {}).name || '';
  await enqueue(app, 'BOOKING_RESCHEDULED', booking.ROWID, { by: user.name, from: { ...before, room_name: fromRoom } });
  await audit(app, user, 'RESCHEDULED', booking.ROWID, {
    from: `${fromRoom} ${before.date} ${before.start}–${before.end}`, to: `${room.name} ${date} ${fromMinutes(startMin)}–${fromMinutes(endMin)}`,
  });
  return toBooking({ ...booking, ...changes }, await participantsOf(app, id), rmap);
}

/** Meeting is running over: take the next 15-min slot if nobody else holds it. */
async function extendMeeting(app, user, id) {
  const booking = await loadBooking(app, id);
  if (booking.status !== 'CONFIRMED') throw badRequest('Booking is not active');
  if (booking.organizer_email !== user.email && !user.isAdmin) throw forbidden('Only the organizer or an admin can extend this meeting');
  const now = nowIST();
  if (normalizeStamp(booking.start_time) > now.stamp) throw badRequest('This meeting has not started yet');
  if (booking.ended_at) throw badRequest('This meeting was ended early and can no longer be extended');
  if (addMinutes(normalizeStamp(booking.end_time), 10) < now.stamp) throw badRequest('This meeting has already ended');

  const date = normalizeStamp(booking.start_time).slice(0, 10);
  const endMin = toMinutes(hhmm(booking.end_time));
  const newEnd = endMin + cfg.SLOT_MINUTES;
  if (newEnd > toMinutes(cfg.OFFICE_END)) throw badRequest(`Can't extend past office hours (${cfg.OFFICE_END})`);
  const [key] = slotKeys(booking.room_id, date, endMin, newEnd, cfg.SLOT_MINUTES);
  try {
    await table(app, 'BookingSlots').insertRow({ booking_id: booking.ROWID, room_id: booking.room_id, slot_key: key });
  } catch (err) {
    if (!isDuplicateError(err)) throw err;
    const holder = await slotHolder(app, key);
    throw new HttpError(409, holder
      ? `Can't extend: the room is booked from ${hhmm(holder.start_time)} by ${holder.organizer_name} ("${holder.title}"). Please wrap up and free the room.`
      : "Can't extend: the next slot is already booked.");
  }
  const updated = await retime(app, booking, newEnd, { end_prompt_for: '', checked_in: true });
  const participants = await participantsOf(app, id);
  // People are not blocked from overrunning, but the organizer is told who has a meeting next.
  const clash = await findPeopleClash(app, participants.filter((p) => p.status === 'CONFIRMED' && !p.left_at).map((p) => p.user_email),
    stamp(date, endMin), stamp(date, newEnd), booking.ROWID);
  await enqueue(app, 'MEETING_EXTENDED', booking.ROWID, { by: user.name });
  await audit(app, user, 'EXTENDED', booking.ROWID, { until: fromMinutes(newEnd) });
  return {
    ...toBooking(updated, participants, await roomsMap(app)),
    warning: clash ? `Heads-up: ${clash.clash.user_name || clash.clash.user_email} has ${clash.what}.` : '',
  };
}

/**
 * Meeting finished early (or was cancelled after it started): keep the time actually used,
 * release every remaining slot so others can book it right away.
 */
async function endMeeting(app, user, id) {
  const booking = await loadBooking(app, id);
  assertCanModify(user, booking);
  const now = nowIST();
  if (normalizeStamp(booking.start_time) > now.stamp) return cancelBooking(app, user, id);

  // The meeting ends now (to the minute): reports count the real time used, and every slot from
  // the current 15-min slot on is released, so the room is bookable right away.
  const startMin = toMinutes(hhmm(booking.start_time));
  const endMin = toMinutes(hhmm(booking.end_time));
  const newEnd = Math.min(endMin, Math.max(startMin + 1, now.minutes));
  const freeFrom = Math.floor(now.minutes / cfg.SLOT_MINUTES) * cfg.SLOT_MINUTES;

  const slots = await query(app, 'BookingSlots', `SELECT * FROM BookingSlots WHERE booking_id = ${sqlId(id)}`);
  for (const s of slots) {
    if (slotMinute(s.slot_key) >= freeFrom) await table(app, 'BookingSlots').deleteRow(s.ROWID);
  }
  await retime(app, booking, newEnd, { checked_in: true, ended_at: now.stamp });
  await enqueue(app, 'MEETING_ENDED', booking.ROWID, { by: user.name, ended_at: fromMinutes(newEnd) });
  await audit(app, user, 'ENDED', booking.ROWID, { ended_at: now.stamp, planned_end: fromMinutes(endMin) });
  return {
    id: booking.ROWID, status: 'ENDED', ended_at: fromMinutes(newEnd), freed_from: fromMinutes(newEnd), planned_end: fromMinutes(endMin),
  };
}

/** "Yes, we are using the room": any participant may confirm, from 15 min before start until the end. */
async function confirmUsage(app, user, id) {
  const booking = await loadBooking(app, id);
  if (booking.status !== 'CONFIRMED') throw badRequest('Booking is not active');
  const parts = await query(app, 'BookingParticipants',
    `SELECT * FROM BookingParticipants WHERE booking_id = ${sqlId(id)} AND status = 'CONFIRMED'`);
  const present = (p) => p.user_email === user.email && (!p.response || p.response === 'ACCEPTED') && !p.left_at;
  if (!user.isAdmin && !parts.some(present)) throw forbidden('Only people who accepted and are in the meeting can confirm it');
  const now = nowIST().stamp;
  if (addMinutes(normalizeStamp(booking.start_time), -cfg.CONFIRM_WINDOW) > now) {
    throw badRequest(`You can confirm from ${cfg.CONFIRM_WINDOW} minutes before the meeting starts`);
  }
  if (normalizeStamp(booking.end_time) <= now) throw badRequest('This meeting has already ended');
  await table(app, 'Bookings').updateRow({ ROWID: booking.ROWID, checked_in: true });
  await audit(app, user, 'CONFIRMED_IN_USE', booking.ROWID);
  return { id: booking.ROWID, checked_in: true };
}

/**
 * Cancel and free the slots. opts.reason (e.g. ROOM_DISABLED) and opts.suggestions are passed
 * to the notification; opts.quiet skips people messages (series cancel sends one summary).
 */
async function cancelBooking(app, user, id, opts = {}) {
  const booking = await loadBooking(app, id);
  assertCanModify(user, booking);
  // Already started: free the rest of the room time but keep what was used.
  if (normalizeStamp(booking.start_time) <= nowIST().stamp) return endMeeting(app, user, id);
  // People who declined keep their DECLINED answer and are not messaged about the cancellation.
  const participants = (await participantsOf(app, id)).filter((p) => p.status !== 'DECLINED');
  await deleteSlots(app, id);
  await table(app, 'Bookings').updateRow({ ROWID: booking.ROWID, status: 'CANCELLED', cancel_reason: opts.reason || 'CANCELLED_BY_USER' });
  if (participants.length) {
    await table(app, 'BookingParticipants').updateRows(participants.map((p) => ({ ROWID: p.ROWID, status: 'CANCELLED' })));
  }
  await enqueue(app, 'BOOKING_CANCELLED', booking.ROWID, {
    cancelled_by: user.name,
    recipients: participants.map((p) => p.user_email),
    reason: opts.reason || '',
    suggestions: opts.suggestions || [],
    quiet: Boolean(opts.quiet),
  });
  await audit(app, user, 'CANCELLED', booking.ROWID, { reason: opts.reason || 'by user' });
  return { id: booking.ROWID, status: 'CANCELLED' };
}

/** Cancel every upcoming meeting of a recurring series (past ones stay for reports). */
async function cancelSeries(app, user, id) {
  const booking = await loadBooking(app, id);
  if (!booking.series_id) throw badRequest('This booking is not part of a series');
  if (booking.organizer_email !== user.email && !user.isAdmin) throw forbidden('Only the organizer or an admin can cancel this series');
  const now = nowIST().stamp;
  const items = (await selectAll(app, 'Bookings', `series_id = '${esc(booking.series_id)}' AND status = 'CONFIRMED'`))
    .filter((b) => normalizeStamp(b.start_time) > now);
  for (const b of items) await cancelBooking(app, user, b.ROWID, { reason: 'SERIES_CANCELLED', quiet: true });
  if (items.length) {
    await enqueue(app, 'SERIES_CANCELLED', items[0].ROWID, {
      by: user.name, dates: items.map((b) => normalizeStamp(b.start_time).slice(0, 10)),
    });
  }
  return { series_id: booking.series_id, cancelled: items.length };
}

async function updateParticipants(app, user, id, body) {
  const booking = await loadBooking(app, id);
  assertCanModify(user, booking);
  const room = await getRoom(app, booking.room_id);
  const wanted = normalizeParticipants(body.participants, booking.organizer_email, room.max_people);
  const wantedUsers = await resolveParticipants(app, wanted);

  const current = await query(
    app, 'BookingParticipants',
    `SELECT * FROM BookingParticipants WHERE booking_id = ${sqlId(id)} AND role = 'CO_PARTNER' AND status = 'CONFIRMED'`,
  );
  const currentEmails = new Set(current.map((p) => p.user_email));
  const added = wantedUsers.filter((u) => !currentEmails.has(u.email));
  const removed = current.filter((p) => !wanted.includes(p.user_email));
  if (added.length) {
    await assertPeopleFree(app, booking.organizer_email, added.map((u) => u.email),
      normalizeStamp(booking.start_time), normalizeStamp(booking.end_time), booking.ROWID);
  }

  const date = normalizeStamp(booking.start_time).slice(0, 10);
  const startMin = toMinutes(hhmm(booking.start_time));
  const endMin = toMinutes(hhmm(booking.end_time));
  await lockPeople(app, booking, added, date, startMin, endMin);
  if (removed.length) {
    const gone = new Set(removed.flatMap((p) => personSlotKeys(p.user_email, date, startMin, endMin)));
    const slots = await query(app, 'BookingSlots', `SELECT * FROM BookingSlots WHERE booking_id = ${sqlId(id)}`);
    for (const x of slots) if (gone.has(x.slot_key)) await table(app, 'BookingSlots').deleteRow(x.ROWID);
  }
  for (const p of removed) await table(app, 'BookingParticipants').deleteRow(p.ROWID);
  // Someone who declined earlier gets their old row back (invited again) instead of a duplicate.
  const declinedRows = new Map((await query(app, 'BookingParticipants',
    `SELECT * FROM BookingParticipants WHERE booking_id = ${sqlId(id)} AND status = 'DECLINED'`)).map((p) => [p.user_email, p]));
  const revived = added.filter((u) => declinedRows.has(u.email));
  const fresh = added.filter((u) => !declinedRows.has(u.email));
  for (const u of revived) {
    await table(app, 'BookingParticipants').updateRow({ ROWID: declinedRows.get(u.email).ROWID, status: 'CONFIRMED', response: 'INVITED' });
  }
  if (fresh.length) {
    await table(app, 'BookingParticipants').insertRows(fresh.map((u) => participantRow(booking, u.email, u.name, 'CO_PARTNER')));
  }
  const cohosts = jsonList(booking.meeting_cohosts).filter((e) => wanted.includes(e));
  await table(app, 'Bookings').updateRow({ ROWID: booking.ROWID, headcount: wanted.length + 1, meeting_cohosts: JSON.stringify(cohosts) });
  if (added.length || removed.length) {
    const change = { added: added.map((u) => u.email), removed: removed.map((p) => p.user_email) };
    await enqueue(app, 'PARTICIPANTS_CHANGED', booking.ROWID, change);
    await audit(app, user, 'PEOPLE_CHANGED', booking.ROWID, change);
  }
  return toBooking({ ...booking, headcount: wanted.length + 1 }, await participantsOf(app, id), await roomsMap(app));
}

const DETAIL_LABELS = {
  title: 'Meeting name', meeting_type: 'Meeting type', client_name: 'Client', purpose: 'Purpose',
};
const shown = (field, v) => (field === 'meeting_type' ? ({ CLIENT: 'Client meeting', INTERNAL: 'Internal meeting' }[v] || v) : String(v || ''));

/** Change the meeting's name, purpose or type (time, room and people stay). Everyone gets was → now. */
async function updateDetails(app, user, id, body) {
  const booking = await loadBooking(app, id);
  assertCanModify(user, booking);
  const pick = (k, fallback) => (body[k] !== undefined ? body[k] : fallback);
  const merged = {
    title: pick('title', booking.title),
    meeting_type: pick('meeting_type', booking.meeting_type || 'INTERNAL'),
    client_name: pick('client_name', booking.client_name),
    purpose: pick('purpose', booking.purpose),
  };
  const next = { title: validateTitle(merged.title), ...validateMeetingInfo(merged) };
  const crm = clientFields({ crm_account_id: pick('crm_account_id', booking.crm_account_id) }, next);
  const changes = Object.keys(DETAIL_LABELS)
    .filter((k) => String(booking[k] || '') !== String(next[k] || ''))
    .map((k) => ({
      field: k, label: DETAIL_LABELS[k], from: shown(k, booking[k]), to: shown(k, next[k]),
    }));
  const parts = await participantsOf(app, id);
  const rmap = await roomsMap(app);
  if (!changes.length) return toBooking(booking, parts, rmap);
  await table(app, 'Bookings').updateRow({ ROWID: booking.ROWID, ...next, ...crm });
  // Participant rows keep a copy of the meeting type for reports.
  if (changes.some((c) => c.field === 'meeting_type' || c.field === 'client_name') && parts.length) {
    await table(app, 'BookingParticipants').updateRows(parts.map((p) => ({ ROWID: p.ROWID, meeting_type: next.meeting_type, client_name: next.client_name })));
  }
  await enqueue(app, 'DETAILS_CHANGED', booking.ROWID, { by: user.name, changes });
  await audit(app, user, 'DETAILS_CHANGED', booking.ROWID, { changed: changes.map((c) => `${c.label}: ${c.from} → ${c.to}`).join('; ') });
  return toBooking({ ...booking, ...next, ...crm }, parts, rmap);
}

/** Invite again someone who declined: they are invited (not accepted) and their time is held again. */
async function reinvite(app, user, id, body) {
  const booking = await loadBooking(app, id);
  assertCanModify(user, booking);
  if (normalizeStamp(booking.start_time) <= nowIST().stamp) throw badRequest('The meeting has already started. Add people with People instead.');
  const email = String((body && body.email) || '').trim().toLowerCase();
  const mine = await query(app, 'BookingParticipants',
    `SELECT * FROM BookingParticipants WHERE booking_id = ${sqlId(id)} AND user_email = '${esc(email)}'`);
  if (mine.some((p) => p.status === 'CONFIRMED')) throw badRequest(`${email} is already in this meeting`);
  const row = mine.find((p) => p.status === 'DECLINED');
  if (!row) throw badRequest('Only people who declined can be re-invited');
  const room = await getRoom(app, booking.room_id);
  const active = (await participantsOf(app, id)).filter((p) => p.status === 'CONFIRMED');
  if (active.length + 1 > Math.min(Number(room.max_people) || 10, 10)) throw badRequest(`${room.name} is full (${active.length} people)`);
  const startStamp = normalizeStamp(booking.start_time);
  await assertPeopleFree(app, booking.organizer_email, [email], startStamp, normalizeStamp(booking.end_time), booking.ROWID);
  await lockPeople(app, booking, [{ email, name: row.user_name }], startStamp.slice(0, 10),
    toMinutes(hhmm(booking.start_time)), toMinutes(hhmm(booking.end_time)));
  await table(app, 'BookingParticipants').updateRow({ ROWID: row.ROWID, status: 'CONFIRMED', response: 'INVITED' });
  await table(app, 'Bookings').updateRow({ ROWID: booking.ROWID, headcount: active.length + 1 });
  await enqueue(app, 'REINVITED', booking.ROWID, { email, name: row.user_name || email, by: user.name });
  await audit(app, user, 'REINVITED', booking.ROWID, { email });
  return toBooking({ ...booking, headcount: active.length + 1 }, await participantsOf(app, id), await roomsMap(app));
}

/** Upcoming meetings in a room (admin preview before disabling it). */
async function upcomingInRoom(app, roomId) {
  return (await selectAll(app, 'Bookings', `room_id = ${sqlId(roomId)} AND status = 'CONFIRMED' AND start_time > '${nowIST().stamp}'`));
}

/**
 * A room was disabled: cancel its upcoming meetings and give each organizer the best
 * alternatives (other rooms / nearby times) in the cancellation message.
 */
async function cancelForDisabledRoom(app, admin, roomId, reason = 'ROOM_DISABLED') {
  const items = await upcomingInRoom(app, roomId);
  for (const b of items) {
    const parts = (await participantsOf(app, b.ROWID)).filter((p) => p.status === 'CONFIRMED');
    const organizer = { email: b.organizer_email, name: b.organizer_name, isAdmin: false };
    let alternatives = [];
    try {
      const res = await suggest.check(app, organizer, {
        date: normalizeStamp(b.start_time).slice(0, 10),
        start: hhmm(b.start_time),
        duration_minutes: Number(b.duration_minutes),
        participants: parts.filter((p) => p.role === 'CO_PARTNER').map((p) => p.user_email),
      });
      alternatives = res.suggestions;
    } catch (e) {
      alternatives = [];
    }
    await cancelBooking(app, { ...admin, isAdmin: true }, b.ROWID, { reason, suggestions: alternatives });
  }
  return items.length;
}

// ---------- Individual participation: accept / decline, leave early, hand over the host role ----------

async function releasePersonLocks(app, bookingId, email, fromMin = 0) {
  const prefix = `${personKey(email)}_`;
  const slots = await query(app, 'BookingSlots', `SELECT * FROM BookingSlots WHERE booking_id = ${sqlId(bookingId)}`);
  for (const x of slots) {
    if (String(x.slot_key).startsWith(prefix) && slotMinute(x.slot_key) >= fromMin) await table(app, 'BookingSlots').deleteRow(x.ROWID);
  }
}

async function myRow(app, bookingId, email) {
  const rows = await query(app, 'BookingParticipants',
    `SELECT * FROM BookingParticipants WHERE booking_id = ${sqlId(bookingId)} AND user_email = '${esc(email)}'`);
  return rows.find((r) => r.status === 'CONFIRMED') || rows[0] || null;
}

/** An invited person accepts or declines, up to the start of the meeting. Declining frees their time. */
async function respond(app, user, id, body) {
  const answer = String((body && body.response) || '').toUpperCase();
  if (!['ACCEPTED', 'DECLINED'].includes(answer)) throw badRequest('Answer must be ACCEPTED or DECLINED');
  const booking = await loadBooking(app, id);
  if (booking.status !== 'CONFIRMED') throw badRequest('Booking is not active');
  const row = await myRow(app, id, user.email);
  if (!row) throw forbidden('You are not invited to this meeting');
  if (row.role === 'ORGANIZER') throw badRequest("You're the organizer of this meeting");
  if (row.status === 'DECLINED') throw badRequest('You already declined. Ask the organizer to add you again.');
  if (normalizeStamp(booking.start_time) <= nowIST().stamp) throw badRequest('The meeting has already started. Use Leave meeting instead.');

  if (answer === 'ACCEPTED') {
    await table(app, 'BookingParticipants').updateRow({ ROWID: row.ROWID, response: 'ACCEPTED' });
  } else {
    await table(app, 'BookingParticipants').updateRow({ ROWID: row.ROWID, response: 'DECLINED', status: 'DECLINED' });
    await releasePersonLocks(app, id, user.email);
    const still = (await participantsOf(app, id)).filter((p) => p.status === 'CONFIRMED');
    const cohosts = jsonList(booking.meeting_cohosts).filter((e) => e !== user.email);
    await table(app, 'Bookings').updateRow({ ROWID: booking.ROWID, headcount: still.length, meeting_cohosts: JSON.stringify(cohosts) });
  }
  await enqueue(app, 'INVITE_RESPONSE', booking.ROWID, { email: user.email, name: user.name, response: answer });
  await audit(app, user, answer === 'ACCEPTED' ? 'INVITE_ACCEPTED' : 'INVITE_DECLINED', booking.ROWID);
  return toBooking(booking, await participantsOf(app, id), await roomsMap(app));
}

// Stop one person's time at "now" (to the minute) and free them from the current slot on.
async function stopPersonNow(app, booking, row) {
  const now = nowIST();
  const date = normalizeStamp(booking.start_time).slice(0, 10);
  const startMin = toMinutes(hhmm(booking.start_time));
  const leftMin = Math.max(startMin + 1, now.minutes);
  await table(app, 'BookingParticipants').updateRow({
    ROWID: row.ROWID,
    left_at: now.stamp,
    end_time: stamp(date, leftMin),
    duration_minutes: leftMin - startMin,
    response: 'ACCEPTED', // they were there
  });
  await releasePersonLocks(app, booking.ROWID, row.user_email, Math.floor(now.minutes / cfg.SLOT_MINUTES) * cfg.SLOT_MINUTES);
  return fromMinutes(leftMin);
}

function assertInProgress(booking) {
  const now = nowIST().stamp;
  if (normalizeStamp(booking.start_time) > now) throw badRequest('The meeting has not started yet');
  if (normalizeStamp(booking.end_time) <= now) throw badRequest('This meeting has already ended');
}

/** A participant leaves while the meeting carries on; their time stops now. */
async function leaveMeeting(app, user, id) {
  const booking = await loadBooking(app, id);
  if (booking.status !== 'CONFIRMED') throw badRequest('Booking is not active');
  const row = await myRow(app, id, user.email);
  if (!row || row.status !== 'CONFIRMED') throw forbidden('You are not in this meeting');
  if (row.role === 'ORGANIZER') throw badRequest("You're the host: choose a new host before leaving, or end the meeting");
  assertInProgress(booking);
  if (row.left_at) throw badRequest('You already left this meeting');
  const leftAt = await stopPersonNow(app, booking, row);
  await enqueue(app, 'PARTICIPANT_LEFT', booking.ROWID, { email: user.email, name: user.name, left_at: leftAt });
  await audit(app, user, 'LEFT_MEETING', booking.ROWID, { left_at: leftAt });
  return { id: booking.ROWID, left_at: leftAt };
}

/**
 * Hand the host role to someone in the meeting. With leave=true (during the meeting) the old host
 * leaves now and the new host carries on; otherwise the old host simply stays as a participant.
 */
async function transferHost(app, user, id, body) {
  const booking = await loadBooking(app, id);
  assertCanModify(user, booking);
  const target = String((body && body.new_host) || '').trim().toLowerCase();
  const rows = await participantsOf(app, id);
  const next = rows.find((p) => p.user_email === target && p.status === 'CONFIRMED' && !p.left_at && p.role !== 'ORGANIZER');
  if (!next) throw badRequest('The new host must be someone in this meeting who has not left');
  const leave = Boolean(body && body.leave);
  if (leave && booking.organizer_email !== user.email) throw forbidden('Only the host can hand over and leave. An admin can change the host without making them leave.');
  if (leave) assertInProgress(booking);
  const old = rows.find((p) => p.role === 'ORGANIZER' && p.status === 'CONFIRMED');

  await table(app, 'BookingParticipants').updateRow({ ROWID: next.ROWID, role: 'ORGANIZER', response: 'ACCEPTED' });
  if (old) await table(app, 'BookingParticipants').updateRow({ ROWID: old.ROWID, role: 'CO_PARTNER' });
  await table(app, 'Bookings').updateRow({ ROWID: booking.ROWID, organizer_email: next.user_email, organizer_name: next.user_name || next.user_email });
  let leftAt = '';
  if (leave && old) leftAt = await stopPersonNow(app, booking, old);

  await enqueue(app, 'HOST_CHANGED', booking.ROWID, {
    from: booking.organizer_name, to: next.user_name || next.user_email, to_email: next.user_email, left_at: leftAt, by: user.name,
  });
  await audit(app, user, 'HOST_CHANGED', booking.ROWID, { from: booking.organizer_email, to: next.user_email, old_host_left_at: leftAt || undefined });
  const fresh = await loadBooking(app, id);
  return { ...toBooking(fresh, await participantsOf(app, id), await roomsMap(app)), left_at: leftAt };
}

module.exports = {
  respond,
  leaveMeeting,
  transferHost,
  createBooking,
  createSeries,
  availability,
  availabilityRange,
  myBookings,
  cancelBooking,
  cancelSeries,
  reschedule,
  updateParticipants,
  updateDetails,
  reinvite,
  extendMeeting,
  endMeeting,
  confirmUsage,
  upcomingInRoom,
  cancelForDisabledRoom,
  SYSTEM,
};
