const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeApp } = require('./fakeCatalyst');
const { nextWorkday } = require('./helpers');

const day = nextWorkday();
const host = { email: 'org@example.com', name: 'Host', isAdmin: false, via: 'web' };
const A = { email: 'a@example.com', name: 'A', isAdmin: false, via: 'web' };
const B = { email: 'b@example.com', name: 'B', isAdmin: false, via: 'web' };
const C = { email: 'c@example.com', name: 'C', isAdmin: false, via: 'web' };

function load() {
  for (const k of Object.keys(require.cache)) {
    if (k.includes('booking_api') && !k.includes('node_modules') && !/[\\/]test[\\/]/.test(k)) delete require.cache[k];
  }
  return { svc: require('../services/bookingService'), reports: require('../services/reportService'), rooms: require('../services/roomService') };
}
async function setup() {
  const m = load();
  const app = createFakeApp();
  for (const u of [host, A, B, C]) await app.datastore().table('OrgUsers').insertRow({ email: u.email, full_name: u.name, is_active: true });
  const list = await m.rooms.listRooms(app);
  return { ...m, app, meeting: list.find((r) => r.name === 'Meeting Room'), sales: list.find((r) => r.name === 'Sales Cabin') };
}
const req = (room, start, duration, people = []) => ({
  room_id: room.id, date: day, start, duration_minutes: duration, title: 'Sync', meeting_type: 'INTERNAL', purpose: 'P', participants: people,
});
const atIST = (t, hhmm) => {
  const ms = Date.parse(`${day}T${hhmm}:00Z`) - 330 * 60000;
  if (Date.now.mock) Date.now.mock.mockImplementation(() => ms);
  else t.mock.method(Date, 'now', () => ms);
};
const row = (app, bookingId, email) => app.tables.BookingParticipants.find((p) => p.booking_id === bookingId && p.user_email === email);
const minutesFor = (report, email) => (report.users.find((u) => u.email === email) || { total_minutes: 0 }).total_minutes;
const admin = { email: 'boss@example.com', name: 'Boss', isAdmin: true, via: 'web' };

test('people added by the host start as invited; the host is accepted', async () => {
  const { svc, app, meeting } = await setup();
  const b = await svc.createBooking(app, host, req(meeting, '10:00', 60, [A.email, B.email]));
  assert.equal(row(app, b.id, host.email).response, 'ACCEPTED');
  assert.equal(row(app, b.id, A.email).response, 'INVITED');
  assert.deepEqual(b.participants.map((p) => p.response), ['ACCEPTED', 'INVITED', 'INVITED']);
});

test('an invited person can accept; declining removes them and frees their time', async () => {
  const { svc, app, meeting, sales } = await setup();
  const b = await svc.createBooking(app, host, req(meeting, '10:00', 60, [A.email, B.email]));
  await svc.respond(app, A, b.id, { response: 'ACCEPTED' });
  assert.equal(row(app, b.id, A.email).response, 'ACCEPTED');
  await svc.respond(app, B, b.id, { response: 'DECLINED' });
  assert.equal(row(app, b.id, B.email).status, 'DECLINED');
  assert.equal(app.tables.Bookings.find((x) => x.ROWID === b.id).headcount, 2);
  const own = await svc.createBooking(app, B, req(sales, '10:00', 60)); // B is free at that time now
  assert.equal(own.room_name, 'Sales Cabin');
});

test('only invited people can answer, and only before the meeting starts', async (t) => {
  const { svc, app, meeting } = await setup();
  const b = await svc.createBooking(app, host, req(meeting, '10:00', 60, [A.email]));
  await assert.rejects(svc.respond(app, C, b.id, { response: 'ACCEPTED' }), { status: 403 });
  await assert.rejects(svc.respond(app, host, b.id, { response: 'DECLINED' }), /organizer/);
  await assert.rejects(svc.respond(app, A, b.id, { response: 'MAYBE' }), /ACCEPTED or DECLINED/);
  atIST(t, '10:05');
  await assert.rejects(svc.respond(app, A, b.id, { response: 'DECLINED' }), /already started/);
});

test('a participant leaving early is counted to the minute; the rest keep counting', async (t) => {
  const { svc, reports, app, meeting, sales } = await setup();
  const b = await svc.createBooking(app, host, req(meeting, '10:00', 60, [A.email, B.email]));
  await svc.respond(app, A, b.id, { response: 'ACCEPTED' });
  await svc.respond(app, B, b.id, { response: 'ACCEPTED' });
  atIST(t, '10:20');
  const left = await svc.leaveMeeting(app, A, b.id);
  assert.equal(left.left_at, '10:20');
  assert.equal(row(app, b.id, A.email).duration_minutes, 20);
  // A can be booked elsewhere from the current slot right away
  await svc.createBooking(app, A, req(sales, '10:15', 30));
  atIST(t, '10:40');
  await svc.endMeeting(app, host, b.id);
  assert.equal(row(app, b.id, A.email).duration_minutes, 20, 'ending the meeting does not change who already left');
  assert.equal(row(app, b.id, B.email).duration_minutes, 40);
  atIST(t, '12:00');
  const r = await reports.timeSpent(app, admin, { from: day, to: day });
  assert.equal(minutesFor(r, B.email), 40);
});

test('unanswered and declined invitations count zero in reports', async (t) => {
  const { svc, reports, app, meeting } = await setup();
  const b = await svc.createBooking(app, host, req(meeting, '10:00', 60, [A.email, B.email, C.email]));
  await svc.respond(app, A, b.id, { response: 'ACCEPTED' });
  await svc.respond(app, B, b.id, { response: 'DECLINED' });
  atIST(t, '12:00');
  const r = await reports.timeSpent(app, admin, { from: day, to: day });
  assert.deepEqual([minutesFor(r, host.email), minutesFor(r, A.email), minutesFor(r, B.email), minutesFor(r, C.email)], [60, 60, 0, 0]);
});

test('leaving is only possible during the meeting, and the host must hand over first', async (t) => {
  const { svc, app, meeting } = await setup();
  const b = await svc.createBooking(app, host, req(meeting, '10:00', 60, [A.email]));
  await svc.respond(app, A, b.id, { response: 'ACCEPTED' });
  await assert.rejects(svc.leaveMeeting(app, A, b.id), /not started/);
  atIST(t, '10:10');
  await assert.rejects(svc.leaveMeeting(app, host, b.id), /new host/);
  await assert.rejects(svc.leaveMeeting(app, C, b.id), { status: 403 });
  await svc.leaveMeeting(app, A, b.id);
  await assert.rejects(svc.leaveMeeting(app, A, b.id), /already left/);
});

test('host hands over to a participant and leaves; the meeting carries on under the new host', async (t) => {
  const { svc, app, meeting } = await setup();
  const b = await svc.createBooking(app, host, req(meeting, '10:00', 60, [A.email, B.email]));
  await svc.respond(app, A, b.id, { response: 'ACCEPTED' });
  atIST(t, '10:25');
  await assert.rejects(svc.transferHost(app, A, b.id, { new_host: B.email }), { status: 403 });
  await assert.rejects(svc.transferHost(app, host, b.id, { new_host: C.email, leave: true }), /in this meeting/);
  const res = await svc.transferHost(app, host, b.id, { new_host: A.email, leave: true });
  assert.equal(res.organizer_email, A.email);
  const booking = app.tables.Bookings.find((x) => x.ROWID === b.id);
  assert.deepEqual([booking.organizer_email, booking.organizer_name], [A.email, 'A']);
  assert.deepEqual([row(app, b.id, A.email).role, row(app, b.id, host.email).role], ['ORGANIZER', 'CO_PARTNER']);
  assert.equal(row(app, b.id, host.email).duration_minutes, 25);
  // the new host now runs the meeting; the old host can't anymore
  await assert.rejects(svc.endMeeting(app, host, b.id), { status: 403 });
  atIST(t, '10:45');
  await svc.endMeeting(app, A, b.id);
  assert.equal(row(app, b.id, A.email).duration_minutes, 45);
  assert.equal(row(app, b.id, host.email).duration_minutes, 25);
  assert.ok(app.tables.NotificationOutbox.some((n) => n.type === 'HOST_CHANGED'));
});

test('host can change host before the meeting without leaving; an invited new host is auto-accepted', async () => {
  const { svc, app, meeting } = await setup();
  const b = await svc.createBooking(app, host, req(meeting, '15:00', 60, [A.email]));
  await svc.transferHost(app, host, b.id, { new_host: A.email });
  assert.equal(row(app, b.id, A.email).response, 'ACCEPTED');
  assert.equal(row(app, b.id, host.email).role, 'CO_PARTNER');
  assert.equal(row(app, b.id, host.email).status, 'CONFIRMED', 'old host stays in the meeting');
});

// ---- Code-review findings ----
test('review #1: a declined meeting no longer appears in the decliner\'s My bookings', async () => {
  const { svc, app, meeting } = await setup();
  const b = await svc.createBooking(app, host, req(meeting, '10:00', 60, [A.email]));
  await svc.respond(app, A, b.id, { response: 'DECLINED' });
  assert.ok(!(await svc.myBookings(app, A)).some((x) => x.id === b.id));
});

test('review #2: cancelling keeps decliners as DECLINED and does not message them', async () => {
  const { svc, app, meeting } = await setup();
  const b = await svc.createBooking(app, host, req(meeting, '10:00', 60, [A.email, B.email]));
  await svc.respond(app, A, b.id, { response: 'DECLINED' });
  await svc.cancelBooking(app, host, b.id);
  assert.equal(row(app, b.id, A.email).status, 'DECLINED');
  const msg = app.tables.NotificationOutbox.find((n) => n.type === 'BOOKING_CANCELLED');
  assert.ok(!JSON.parse(msg.payload).recipients.includes(A.email));
});

test('review #4: hand-over returns the old host\'s exact leave time', async (t) => {
  const { svc, app, meeting } = await setup();
  const b = await svc.createBooking(app, host, req(meeting, '10:00', 60, [A.email, B.email]));
  atIST(t, '10:20');
  await svc.leaveMeeting(app, A, b.id);
  atIST(t, '10:45');
  const res = await svc.transferHost(app, host, b.id, { new_host: B.email, leave: true });
  assert.equal(res.left_at, '10:45');
});

test('review #6: an admin can change the host but cannot make the organizer "leave"', async (t) => {
  const { svc, app, meeting } = await setup();
  const b = await svc.createBooking(app, host, req(meeting, '10:00', 60, [A.email]));
  atIST(t, '10:20');
  await assert.rejects(svc.transferHost(app, admin, b.id, { new_host: A.email, leave: true }), /Only the host/);
  await svc.transferHost(app, admin, b.id, { new_host: A.email });
  assert.equal(row(app, b.id, host.email).left_at, null, 'organizer time not cut by an admin');
});

test('review #9: extend warning ignores people who already left', async (t) => {
  const { svc, app, meeting, sales } = await setup();
  const b = await svc.createBooking(app, host, req(meeting, '10:00', 60, [A.email]));
  atIST(t, '10:20');
  await svc.leaveMeeting(app, A, b.id);
  await svc.createBooking(app, A, req(sales, '11:00', 30));
  atIST(t, '10:55');
  const ext = await svc.extendMeeting(app, host, b.id);
  assert.equal(ext.warning, '');
});

test('review #10: only people who accepted and are still there can confirm the room is in use', async (t) => {
  const { svc, app, meeting } = await setup();
  const b = await svc.createBooking(app, host, req(meeting, '10:00', 60, [A.email, B.email]));
  await svc.respond(app, B, b.id, { response: 'ACCEPTED' });
  atIST(t, '09:50');
  await assert.rejects(svc.confirmUsage(app, A, b.id), { status: 403 }); // never accepted
  atIST(t, '10:05');
  await svc.leaveMeeting(app, B, b.id);
  await assert.rejects(svc.confirmUsage(app, B, b.id), { status: 403 }); // already left
  assert.deepEqual(await svc.confirmUsage(app, host, b.id), { id: b.id, checked_in: true });
});
