const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeApp } = require('./fakeCatalyst');
const svc = require('../services/bookingService');
const reports = require('../services/reportService');
const { listRooms } = require('../services/roomService');
const { nowIST, addMinutes } = require('../lib/time');

const tomorrow = require('./helpers').nextWorkday();
const organizer = { email: 'org@example.com', name: 'Organizer', zuid: '1', isAdmin: false };
const admin = { email: 'boss@example.com', name: 'Boss', zuid: '9', isAdmin: true };

async function setup() {
  const app = createFakeApp();
  const people = ['org', 'a', 'b', 'c', 'boss', ...Array.from({ length: 10 }, (_, i) => `u${i}`)];
  for (const p of people) {
    await app.datastore().table('OrgUsers').insertRow({ email: `${p}@example.com`, full_name: p.toUpperCase(), is_active: true });
  }
  const rooms = await listRooms(app);
  return { app, rooms, meeting: rooms.find((r) => r.name === 'Meeting Room'), sales: rooms.find((r) => r.name === 'Sales Cabin') };
}

const req = (room, start, duration, extra = {}) => ({
  room_id: room.id, date: tomorrow, start, duration_minutes: duration, title: 'Sync', meeting_type: 'INTERNAL', purpose: 'Planning', participants: [], ...extra,
});

// userService caches the directory per process; reset between tests.
test.beforeEach(() => { delete require.cache[require.resolve('../services/userService')]; });

test('seeds the two rooms', async () => {
  const { rooms } = await setup();
  assert.deepEqual(rooms.map((r) => r.name), ['Meeting Room', 'Sales Cabin']);
});

test('20 parallel requests for the same slot → exactly one wins', async () => {
  const { app, meeting } = await setup();
  const results = await Promise.allSettled(
    Array.from({ length: 20 }, () => svc.createBooking(app, organizer, req(meeting, '10:00', 60))),
  );
  const ok = results.filter((r) => r.status === 'fulfilled');
  const conflicts = results.filter((r) => r.status === 'rejected' && r.reason.status === 409);
  assert.equal(ok.length, 1);
  assert.equal(conflicts.length, 19);
  assert.equal(app.tables.BookingSlots.filter((s) => String(s.room_id) !== '0').length, 4, 'one set of room slots');
  assert.equal(app.tables.Bookings.length, 1);
  assert.match(conflicts[0].reason.message, /already allocated 10:00–11:00 to Organizer/);
});

test('overlap rejected, back-to-back and other room allowed, cancel frees slot', async () => {
  const { app, meeting, sales } = await setup();
  const first = await svc.createBooking(app, organizer, req(meeting, '10:00', 60));
  await assert.rejects(svc.createBooking(app, organizer, req(meeting, '10:30', 60)), { status: 409 });
  await svc.createBooking(app, organizer, req(meeting, '11:00', 60));
  await svc.createBooking(app, { email: 'b@example.com', name: 'B', isAdmin: false }, req(sales, '10:00', 60));
  await svc.cancelBooking(app, organizer, first.id);
  await svc.createBooking(app, organizer, req(meeting, '10:00', 30));
  const day = await svc.availability(app, tomorrow);
  assert.deepEqual(day.bookings.map((b) => `${b.room_name} ${b.start}-${b.end}`).sort(),
    ['Meeting Room 10:00-10:30', 'Meeting Room 11:00-12:00', 'Sales Cabin 10:00-11:00']);
});

test('headcount 1..10 and only active org users', async () => {
  const { app, meeting } = await setup();
  const nine = Array.from({ length: 9 }, (_, i) => `u${i}@example.com`);
  const b = await svc.createBooking(app, organizer, req(meeting, '09:00', 30, { participants: nine }));
  assert.equal(b.headcount, 10);
  await assert.rejects(svc.createBooking(app, organizer, req(meeting, '13:00', 30, { participants: [...nine, 'a@example.com'] })), { status: 400 });
  await assert.rejects(svc.createBooking(app, organizer, req(meeting, '13:00', 30, { participants: ['ghost@example.com'] })), /Not active organization users/);
  assert.equal(app.tables.Bookings.length, 1);
});

test('only organizer or admin can cancel / edit people; edits notify', async () => {
  const { app, meeting } = await setup();
  const b = await svc.createBooking(app, organizer, req(meeting, '15:00', 60, { participants: ['a@example.com'] }));
  const other = { email: 'a@example.com', name: 'A', isAdmin: false };
  await assert.rejects(svc.cancelBooking(app, other, b.id), { status: 403 });
  const edited = await svc.updateParticipants(app, organizer, b.id, { participants: ['b@example.com', 'c@example.com'] });
  assert.equal(edited.headcount, 3);
  assert.deepEqual(edited.participants.map((p) => p.email).sort(), ['b@example.com', 'c@example.com', 'org@example.com']);
  const types = app.tables.NotificationOutbox.map((n) => n.type);
  assert.deepEqual(types, ['BOOKING_CONFIRMED', 'PARTICIPANTS_CHANGED']);
  await svc.cancelBooking(app, admin, b.id);
  assert.ok(app.tables.BookingParticipants.every((p) => p.status === 'CANCELLED'));
});

test('report credits every participant the full duration of finished meetings only', async () => {
  const { app, meeting, sales } = await setup();
  const P = app.datastore().table('BookingParticipants');
  const mk = (email, role, room, start, end, mins, status = 'CONFIRMED') => P.insertRow({
    booking_id: 1, room_id: room.id, user_email: email, role, start_time: start, end_time: end, duration_minutes: mins, status,
  });
  await mk('org@example.com', 'ORGANIZER', meeting, '2026-01-05 10:00:00', '2026-01-05 11:00:00', 60);
  await mk('a@example.com', 'CO_PARTNER', meeting, '2026-01-05 10:00:00', '2026-01-05 11:00:00', 60);
  await mk('a@example.com', 'ORGANIZER', sales, '2026-01-06 10:00:00', '2026-01-06 10:30:00', 30);
  await mk('a@example.com', 'ORGANIZER', sales, '2026-01-07 10:00:00', '2026-01-07 10:30:00', 30, 'CANCELLED');
  await mk('a@example.com', 'ORGANIZER', sales, `${tomorrow} 10:00:00`, `${tomorrow} 10:30:00`, 30); // future

  const all = await reports.timeSpent(app, admin, { from: '2026-01-01', to: tomorrow });
  const a = all.users.find((u) => u.email === 'a@example.com');
  assert.equal(a.total_minutes, 90);
  assert.equal(a.copartner_minutes, 60);
  assert.equal(a.organizer_minutes, 30);
  assert.equal(a.rooms[sales.id], 30);
  assert.equal(all.users.find((u) => u.email === 'org@example.com').total_minutes, 60);

  const mine = await reports.timeSpent(app, organizer, { from: '2026-01-01', to: tomorrow });
  assert.deepEqual(mine.users.map((u) => u.email), ['org@example.com']);
  assert.equal(mine.utilization, undefined);
});

test('purpose and client are stored, shown and reported', async () => {
  const { app, meeting } = await setup();
  await assert.rejects(svc.createBooking(app, organizer, req(meeting, '10:00', 30, { meeting_type: '' })), /internal or a client/);
  await assert.rejects(svc.createBooking(app, organizer, req(meeting, '10:00', 30, { purpose: ' ' })), /Purpose/);
  await assert.rejects(svc.createBooking(app, organizer, req(meeting, '10:00', 30, { meeting_type: 'CLIENT' })), /Client name/);
  const b = await svc.createBooking(app, organizer, req(meeting, '10:00', 30, {
    meeting_type: 'client', client_name: ' Acme Corp ', purpose: 'Demo', participants: ['a@example.com'],
  }));
  assert.equal(b.meeting_type, 'CLIENT');
  assert.equal(b.client_name, 'Acme Corp');
  const day = await svc.availability(app, tomorrow);
  assert.equal(day.bookings[0].purpose, 'Demo');
  assert.ok(app.tables.BookingParticipants.every((p) => p.meeting_type === 'CLIENT' && p.client_name === 'Acme Corp'));
  const internal = await svc.createBooking(app, organizer, req(meeting, '11:00', 30, { client_name: 'ignored' }));
  assert.equal(internal.client_name, '');
});

test('any number of rooms: admin-added rooms are bookable and appear in the grid', async () => {
  const { app } = await setup();
  const rooms = require('../services/roomService');
  const boardroom = await rooms.createRoom(app, { name: 'Board Room', max_people: 8, floor: '2' });
  await rooms.createRoom(app, { name: 'Training Hall', max_people: 10 });
  await assert.rejects(rooms.createRoom(app, { name: 'Huge', max_people: 25 }), /Max people/);
  await svc.createBooking(app, organizer, req(boardroom, '10:00', 60));
  const day = await svc.availability(app, tomorrow);
  assert.deepEqual(day.rooms.map((r) => r.name), ['Board Room', 'Meeting Room', 'Sales Cabin', 'Training Hall']);
  const eight = Array.from({ length: 8 }, (_, i) => `u${i}@example.com`);
  await assert.rejects(svc.createBooking(app, organizer, req(boardroom, '12:00', 30, { participants: eight })), /at most 8/);
});

// Freeze the clock at an IST wall time on `tomorrow` (IST = UTC + 05:30).
const atIST = (t, hhmm) => {
  const ms = Date.parse(`${tomorrow}T${hhmm}:00Z`) - 330 * 60000;
  // Re-point an existing fake clock instead of stacking a second mock: stacked mocks restore
  // out of order and leak a fake time into later tests.
  if (Date.now.mock) Date.now.mock.mockImplementation(() => ms);
  else t.mock.method(Date, 'now', () => ms);
};

test('a person cannot be in two meetings at once (any room)', async () => {
  const { app, meeting, sales } = await setup();
  await svc.createBooking(app, organizer, req(meeting, '10:00', 60, { participants: ['a@example.com'] }));
  await assert.rejects(svc.createBooking(app, organizer, req(sales, '10:30', 30)), /You already have "Sync" 10:00–11:00/);
  const other = { email: 'b@example.com', name: 'B', isAdmin: false };
  await assert.rejects(svc.createBooking(app, other, req(sales, '10:30', 30, { participants: ['a@example.com'] })), /A is already in "Sync"/);
  await svc.createBooking(app, other, req(sales, '10:30', 30)); // B alone is fine
});

test('extend takes the next 15 min only if free; end now frees remaining slots', async (t) => {
  const { app, meeting } = await setup();
  const mine = await svc.createBooking(app, organizer, req(meeting, '10:00', 60));
  const other = { email: 'b@example.com', name: 'B', isAdmin: false };
  await svc.createBooking(app, other, req(meeting, '11:15', 30));

  atIST(t, '10:50');
  const ext = await svc.extendMeeting(app, organizer, mine.id);
  assert.equal(ext.end, '11:15');
  await assert.rejects(svc.extendMeeting(app, organizer, mine.id), /booked from 11:15 by B/);

  atIST(t, '10:20');
  const ended = await svc.endMeeting(app, organizer, mine.id);
  assert.equal(ended.ended_at, '10:20'); // exact time, logged
  const parts = app.tables.BookingParticipants.filter((p) => p.booking_id === mine.id);
  assert.ok(parts.every((p) => p.duration_minutes === 20 && p.end_time.endsWith('10:20:00')));
  const row = app.tables.Bookings.find((x) => x.ROWID === mine.id);
  assert.match(row.ended_at, / 10:20:00$/);
  assert.ok(app.tables.AuditLog.some((l) => l.action === 'ENDED' && l.booking_id === mine.id));
  // freed instantly: the current slot (10:15) is bookable by someone else right away
  await svc.createBooking(app, { email: 'c@example.com', name: 'C', isAdmin: false }, req(meeting, '10:15', 45));
  await assert.rejects(svc.extendMeeting(app, organizer, mine.id), /ended early/);
});

test('cancel after start keeps used time; confirm usage window', async (t) => {
  const { app, meeting } = await setup();
  const b = await svc.createBooking(app, organizer, req(meeting, '14:00', 60, { participants: ['a@example.com'] }));
  const a = { email: 'a@example.com', name: 'A', isAdmin: false };
  await svc.respond(app, a, b.id, { response: 'ACCEPTED' }); // only accepted people confirm the room
  atIST(t, '13:30');
  await assert.rejects(svc.confirmUsage(app, a, b.id), /from 15 minutes before/);
  atIST(t, '13:50');
  assert.deepEqual(await svc.confirmUsage(app, a, b.id), { id: b.id, checked_in: true });
  await assert.rejects(svc.confirmUsage(app, { email: 'c@example.com', isAdmin: false }, b.id), { status: 403 });
  atIST(t, '14:10');
  const r = await svc.cancelBooking(app, organizer, b.id);
  assert.equal(r.status, 'ENDED');
  assert.equal(app.tables.Bookings.find((x) => x.ROWID === b.id).duration_minutes, 10); // 14:00 → 14:10, exact
});

test('20 DIFFERENT people race for the same room and time: exactly one booking, 19 told it is taken', async () => {
  const { app, sales } = await setup();
  const people = Array.from({ length: 20 }, (_, i) => ({ email: `racer${i}@example.com`, name: `Racer ${i}`, isAdmin: false }));
  const results = await Promise.allSettled(people.map((p) => svc.createBooking(app, p, req(sales, '14:00', 30))));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  const rejected = results.filter((r) => r.status === 'rejected');
  assert.equal(rejected.length, 19);
  assert.ok(rejected.every((r) => r.reason.status === 409 && /already allocated 14:00–14:30/.test(r.reason.message)));
  assert.equal(app.tables.Bookings.filter((b) => b.status === 'CONFIRMED' && b.room_id === sales.id).length, 1);
  // ...and once taken, a later attempt by anyone else is rejected too.
  await assert.rejects(svc.createBooking(app, { email: 'late@example.com', name: 'Late', isAdmin: false }, req(sales, '14:15', 30)), { status: 409 });
});

test('same person, two different rooms, same instant: only one booking succeeds', async () => {
  const { app, meeting, sales } = await setup();
  const results = await Promise.allSettled([
    svc.createBooking(app, organizer, req(meeting, '11:00', 60)),
    svc.createBooking(app, organizer, req(sales, '11:00', 60)),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  const rejected = results.find((r) => r.status === 'rejected');
  assert.equal(rejected.reason.status, 409);
});

test('a booking that fails while saving participants leaves no booking and no slot locks behind', async () => {
  const { app, meeting } = await setup();
  const ds = app.datastore();
  const realTable = ds.table;
  // The Data Store refuses the participant rows (e.g. a bad column value): the whole booking must roll back.
  ds.table = (name) => {
    const t = realTable(name);
    if (name !== 'BookingParticipants') return t;
    return { ...t, insertRows: async () => { throw new Error('Invalid input value for left_at. datetime value expected'); } };
  };
  app.datastore = () => ds;
  await assert.rejects(svc.createBooking(app, organizer, req(meeting, '10:00', 30, { participants: ['a@example.com'] })), /left_at/);
  assert.equal(app.tables.Bookings.length, 0, 'no pending booking left');
  assert.equal(app.tables.BookingSlots.length, 0, 'room and person locks released');
  ds.table = realTable;
  const ok = await svc.createBooking(app, organizer, req(meeting, '10:00', 30));
  assert.equal(ok.status, 'CONFIRMED', 'the same slot can be booked straight away');
});
