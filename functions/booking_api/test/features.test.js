const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeApp } = require('./fakeCatalyst');
const { nextWorkday } = require('./helpers');
const { addMinutes } = require('../lib/time');

const day = nextWorkday();
const later = (n) => addMinutes(`${day} 00:00:00`, n * 24 * 60).slice(0, 10);
const weekday = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();
const org = { email: 'org@example.com', name: 'Organizer', isAdmin: false, via: 'web' };
const admin = { email: 'boss@example.com', name: 'Boss', isAdmin: true, via: 'web' };

// Fresh module graph per test: services cache the directory, settings and holidays.
function load() {
  for (const k of Object.keys(require.cache)) {
    if (k.includes('booking_api') && !k.includes('node_modules') && !k.includes(`${require('path').sep}test${require('path').sep}`)) delete require.cache[k];
  }
  return {
    svc: require('../services/bookingService'),
    policy: require('../lib/policy'),
    rooms: require('../services/roomService'),
    audit: require('../lib/audit'),
  };
}

async function setup() {
  const m = load();
  const app = createFakeApp();
  for (const p of ['org', 'a', 'b', 'c', 'boss']) {
    await app.datastore().table('OrgUsers').insertRow({ email: `${p}@example.com`, full_name: p.toUpperCase(), is_active: true });
  }
  const list = await m.rooms.listRooms(app);
  return {
    ...m, app, meeting: list.find((r) => r.name === 'Meeting Room'), sales: list.find((r) => r.name === 'Sales Cabin'),
  };
}
const req = (room, date, start, duration, extra = {}) => ({
  room_id: room.id, date, start, duration_minutes: duration, title: 'Sync', meeting_type: 'INTERNAL', purpose: 'P', participants: [], ...extra,
});
const outbox = (app) => (app.tables.NotificationOutbox || []).map((n) => n.type);

test('Sundays and every Saturday are closed; holidays closed', async () => {
  const { svc, policy, app, meeting } = await setup();
  const next = (pred) => { let d = day; while (!pred(d)) d = addMinutes(`${d} 00:00:00`, 24 * 60).slice(0, 10); return d; };
  const nth = (d) => Math.ceil(Number(d.slice(8, 10)) / 7);
  const sun = next((d) => weekday(d) === 0);
  const offSat = next((d) => weekday(d) === 6 && [2, 4].includes(nth(d)));
  const formerWorkSat = next((d) => weekday(d) === 6 && [1, 3, 5].includes(nth(d)));
  await assert.rejects(svc.createBooking(app, org, req(meeting, sun, '10:00', 60)), /weekend/);
  await assert.rejects(svc.createBooking(app, org, req(meeting, offSat, '10:00', 60)), /non-working Saturday/);
  await assert.rejects(svc.createBooking(app, org, req(meeting, formerWorkSat, '10:00', 60)), /non-working Saturday/, '1st/3rd/5th Saturdays are no longer working days');
  const workday = next((d) => weekday(d) >= 1 && weekday(d) <= 5);
  const b = await svc.createBooking(app, org, req(meeting, workday, '10:00', 60));
  assert.equal(b.date, workday);
  assert.equal((await svc.availability(app, formerWorkSat)).closed, 'Office closed (non-working Saturday)');
  await policy.addHoliday(app, { date: day, name: 'Diwali' });
  await assert.rejects(svc.createBooking(app, org, req(meeting, day, '10:00', 60)), /Holiday: Diwali/);
  await assert.rejects(policy.addHoliday(app, { date: day, name: 'Again' }), /already a holiday/);
  assert.equal((await svc.availability(app, day)).closed, 'Holiday: Diwali');
});

test('fair-use limits: max upcoming bookings and max hours per week; admins exempt', async () => {
  const { svc, policy, app, meeting } = await setup();
  await policy.setLimits(app, { max_future_bookings: 2, max_hours_per_week: 0 });
  await svc.createBooking(app, org, req(meeting, day, '09:00', 60));
  await svc.createBooking(app, org, req(meeting, day, '11:00', 60));
  await assert.rejects(svc.createBooking(app, org, req(meeting, day, '13:00', 60)), /2 upcoming bookings \(limit 2\)/);
  await svc.createBooking(app, admin, req(meeting, day, '13:00', 60)); // admin not limited

  await policy.setLimits(app, { max_future_bookings: 0, max_hours_per_week: 3 });
  await svc.createBooking(app, org, req(meeting, day, '15:00', 60)); // 3 h used
  await assert.rejects(svc.createBooking(app, org, req(meeting, day, '17:00', 30)), /Weekly limit is 3 h/);
  await assert.rejects(policy.setLimits(app, { max_hours_per_week: -1 }), /0–1000/);
});

test('reschedule: moves time/room, keeps the slot on clash, frees old slots', async () => {
  const { svc, app, meeting, sales } = await setup();
  const b = await svc.createBooking(app, org, req(meeting, day, '10:00', 60, { participants: ['a@example.com'] }));
  const other = { email: 'b@example.com', name: 'B', isAdmin: false };
  await svc.createBooking(app, other, req(meeting, day, '14:00', 60));

  await assert.rejects(svc.reschedule(app, org, b.id, { start: '13:30' }), { status: 409 }); // overlaps B 14:00
  const roomSlots = (id) => app.tables.BookingSlots.filter((s) => s.booking_id === id && String(s.room_id) !== '0');
  assert.equal(roomSlots(b.id).length, 4, 'original slots kept');

  // Overlapping move in the same room (10:00 → 10:30) works: shared slots are reused.
  const moved = await svc.reschedule(app, org, b.id, { start: '10:30' });
  assert.deepEqual([moved.start, moved.end], ['10:30', '11:30']);
  const keys = roomSlots(b.id).map((s) => s.slot_key.slice(-4)).sort();
  assert.deepEqual(keys, ['1030', '1045', '1100', '1115']);

  const toSales = await svc.reschedule(app, org, b.id, { room_id: sales.id, start: '16:00', duration_minutes: 30 });
  assert.equal(toSales.room_name, 'Sales Cabin');
  assert.ok(app.tables.BookingParticipants.filter((p) => p.booking_id === b.id).every((p) => p.room_id === sales.id && p.duration_minutes === 30));
  await svc.createBooking(app, other, req(meeting, day, '10:30', 60)); // old time is free again
  assert.ok(outbox(app).includes('BOOKING_RESCHEDULED'));
  await assert.rejects(svc.reschedule(app, { email: 'a@example.com', isAdmin: false }, b.id, { start: '09:00' }), { status: 403 });
});

test('weekly series books free weeks, skips busy / holiday weeks with reasons, one summary message', async () => {
  const { svc, policy, app, meeting } = await setup();
  const other = { email: 'b@example.com', name: 'B', isAdmin: false };
  await svc.createBooking(app, other, req(meeting, later(7), '10:00', 60)); // week 2 busy
  await policy.addHoliday(app, { date: later(14), name: 'Founders Day' }); // week 3 holiday
  const r = await svc.createSeries(app, org, { ...req(meeting, day, '10:00', 60), repeat: { frequency: 'WEEKLY', count: 4 } });
  assert.deepEqual(r.created.map((b) => b.date), [day, later(21)]);
  assert.deepEqual(r.skipped.map((s) => s.date), [later(7), later(14)]);
  assert.match(r.skipped[0].reason, /already allocated/);
  assert.ok(r.skipped[0].suggestions.length > 0);
  assert.match(r.skipped[1].reason, /Founders Day/);
  assert.ok(r.created.every((b) => b.series_id === r.series_id));
  assert.equal(outbox(app).filter((t) => t === 'SERIES_CONFIRMED').length, 1);
  const perMeeting = app.tables.NotificationOutbox.filter((n) => n.type === 'BOOKING_CONFIRMED' && r.created.some((c) => c.id === n.booking_id));
  assert.ok(perMeeting.length === 2 && perMeeting.every((n) => JSON.parse(n.payload).quiet === true));

  const cancelled = await svc.cancelSeries(app, org, r.created[0].id);
  assert.equal(cancelled.cancelled, 2);
  assert.ok(outbox(app).includes('SERIES_CANCELLED'));
  await assert.rejects(svc.createSeries(app, org, { ...req(meeting, day, '10:00', 60), repeat: { frequency: 'WEEKLY', count: 30 } }), /2–12/);
});

test('daily series uses working days only', async () => {
  const { svc, app, meeting } = await setup();
  const r = await svc.createSeries(app, org, { ...req(meeting, day, '09:00', 30), repeat: { frequency: 'DAILY', count: 6 } });
  assert.equal(r.created.length, 6);
  const nth = (d) => Math.ceil(Number(d.slice(8, 10)) / 7);
  assert.ok(r.created.every((b) => weekday(b.date) !== 0 && (weekday(b.date) !== 6 || [1, 3, 5].includes(nth(b.date)))));
});

test('disabling a room cancels its upcoming meetings with alternatives', async () => {
  const { svc, rooms, app, meeting } = await setup();
  const b = await svc.createBooking(app, org, req(meeting, day, '10:00', 60, { participants: ['a@example.com'] }));
  await rooms.updateRoom(app, meeting.id, { ...meeting, is_active: false });
  assert.equal(await svc.cancelForDisabledRoom(app, admin, meeting.id), 1);
  const row = app.tables.Bookings.find((x) => x.ROWID === b.id);
  assert.deepEqual([row.status, row.cancel_reason], ['CANCELLED', 'ROOM_DISABLED']);
  const msg = app.tables.NotificationOutbox.find((n) => n.type === 'BOOKING_CANCELLED');
  const payload = JSON.parse(msg.payload);
  assert.equal(payload.reason, 'ROOM_DISABLED');
  assert.ok(payload.suggestions.length > 0 && payload.suggestions.every((s) => s.room_name === 'Sales Cabin'));
});

test('extend warns when a participant has a meeting next; history and audit are kept', async (t) => {
  const { svc, audit, app, meeting, sales } = await setup();
  const b = await svc.createBooking(app, org, req(meeting, day, '10:00', 60, { participants: ['a@example.com'] }));
  await svc.createBooking(app, { email: 'c@example.com', name: 'C', isAdmin: false }, req(sales, day, '11:00', 30, { participants: ['a@example.com'] }));
  const ms = Date.parse(`${day}T10:55:00Z`) - 330 * 60000;
  t.mock.method(Date, 'now', () => ms);
  const ext = await svc.extendMeeting(app, org, b.id);
  assert.match(ext.warning, /A has "Sync" 11:00–11:30/);

  t.mock.restoreAll();
  const c = await svc.createBooking(app, org, req(meeting, later(7), '15:00', 30)); // same weekday next week: always a working day
  await svc.cancelBooking(app, org, c.id);
  const mine = await svc.myBookings(app, org);
  const cancelled = mine.find((x) => x.id === c.id);
  assert.deepEqual([cancelled.status, cancelled.cancel_reason], ['CANCELLED', 'CANCELLED_BY_USER']);

  const log = await audit.listAudit(app, { booking_id: b.id });
  assert.deepEqual(log.map((l) => l.action).sort(), ['BOOKED', 'EXTENDED']);
  assert.equal(log.find((l) => l.action === 'EXTENDED').actor, 'org@example.com');
});

test('holiday import: adds valid rows, skips invalid and duplicates with reasons', async () => {
  const { policy, app } = await setup();
  await policy.addHoliday(app, { date: later(30), name: 'Existing' });
  const r = await policy.importHolidays(app, [
    { date: later(40), name: 'Diwali' }, { date: later(41), name: 'Diwali (day 2)' },
    { date: later(30), name: 'Again' }, { date: '2026-13-01', name: 'Bad' }, { date: later(50), name: '' }, { date: later(40), name: 'Dup in file' },
  ]);
  assert.deepEqual(r.added.map((x) => x.name), ['Diwali', 'Diwali (day 2)']);
  assert.deepEqual(r.skipped.map((x) => x.reason), ['Already a holiday', 'Invalid date', 'Missing name', 'Already a holiday']);
  assert.equal(r.holidays.length, 3);
  await assert.rejects(policy.importHolidays(app, []), /No holidays/);
});

test('person removed from a meeting can book that time elsewhere', async () => {
  const { svc, app, meeting, sales } = await setup();
  const b = await svc.createBooking(app, org, req(meeting, day, '10:00', 60, { participants: ['a@example.com'] }));
  await svc.updateParticipants(app, org, b.id, { participants: [] });
  const a = { email: 'a@example.com', name: 'A', isAdmin: false };
  const own = await svc.createBooking(app, a, req(sales, day, '10:00', 60));
  assert.equal(own.room_name, 'Sales Cabin');
});

test('adding a person races their own booking elsewhere: only one wins', async () => {
  const { svc, app, meeting, sales } = await setup();
  const b = await svc.createBooking(app, org, req(meeting, day, '10:00', 60));
  const bUser = { email: 'b@example.com', name: 'B', isAdmin: false };
  const results = await Promise.allSettled([
    svc.updateParticipants(app, org, b.id, { participants: ['b@example.com'] }),
    svc.createBooking(app, bUser, req(sales, day, '10:00', 60)),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
});

test('rescheduling into a time races a new booking of the same person: only one wins', async () => {
  const { svc, app, meeting, sales } = await setup();
  const b = await svc.createBooking(app, org, req(meeting, day, '10:00', 60));
  const results = await Promise.allSettled([
    svc.reschedule(app, org, b.id, { start: '15:00' }),
    svc.createBooking(app, org, req(sales, day, '15:00', 60)),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
});
