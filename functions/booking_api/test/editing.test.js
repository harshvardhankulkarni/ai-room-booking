// Editing a booked meeting: details (title / purpose / meeting type), and re-inviting people who declined.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeApp } = require('./fakeCatalyst');
const { nextWorkday } = require('./helpers');

const day = nextWorkday();
const host = { email: 'org@example.com', name: 'Host', isAdmin: false, via: 'web' };
const A = { email: 'a@example.com', name: 'A', isAdmin: false, via: 'web' };
const B = { email: 'b@example.com', name: 'B', isAdmin: false, via: 'web' };
const admin = { email: 'boss@example.com', name: 'Boss', isAdmin: true, via: 'web' };

function load() {
  for (const k of Object.keys(require.cache)) {
    if (k.includes('booking_api') && !k.includes('node_modules') && !/[\\/]test[\\/]/.test(k)) delete require.cache[k];
  }
  return { svc: require('../services/bookingService'), rooms: require('../services/roomService') };
}
async function setup() {
  const m = load();
  const app = createFakeApp();
  for (const u of [host, A, B]) await app.datastore().table('OrgUsers').insertRow({ email: u.email, full_name: u.name, is_active: true });
  const list = await m.rooms.listRooms(app);
  return { ...m, app, meeting: list.find((r) => r.name === 'Meeting Room'), sales: list.find((r) => r.name === 'Sales Cabin') };
}
const req = (room, start, duration, people = []) => ({
  room_id: room.id, date: day, start, duration_minutes: duration, title: 'Sync', meeting_type: 'INTERNAL', purpose: 'Weekly sync', participants: people,
});
const outbox = (app, type) => app.tables.NotificationOutbox.filter((n) => n.type === type).map((n) => ({ ...n, payload: JSON.parse(n.payload || '{}') }));
const rows = (app, bookingId, email) => app.tables.BookingParticipants.filter((p) => p.booking_id === bookingId && p.user_email === email);

test('the host changes title and purpose; everyone is told what was and what is now', async () => {
  const { svc, app, meeting } = await setup();
  const b = await svc.createBooking(app, host, req(meeting, '10:00', 60, [A.email]));
  const out = await svc.updateDetails(app, host, b.id, { title: 'Q3 planning', purpose: 'Plan Q3 targets' });
  assert.equal(out.title, 'Q3 planning');
  assert.equal(out.purpose, 'Plan Q3 targets');
  const saved = app.tables.Bookings.find((x) => x.ROWID === b.id);
  assert.deepEqual([saved.title, saved.purpose, saved.meeting_type], ['Q3 planning', 'Plan Q3 targets', 'INTERNAL']);
  const [n] = outbox(app, 'DETAILS_CHANGED');
  assert.deepEqual(n.payload.changes, [
    { field: 'title', label: 'Meeting name', from: 'Sync', to: 'Q3 planning' },
    { field: 'purpose', label: 'Purpose', from: 'Weekly sync', to: 'Plan Q3 targets' },
  ]);
  assert.equal(n.payload.by, 'Host');
  assert.equal(saved.start_time.slice(11, 16), '10:00'); // time untouched
});

test('switching to a client meeting needs a client name; nothing changed means no message', async () => {
  const { svc, app, meeting } = await setup();
  const b = await svc.createBooking(app, host, req(meeting, '10:00', 30));
  await assert.rejects(svc.updateDetails(app, host, b.id, { meeting_type: 'CLIENT' }), { status: 400 });
  const out = await svc.updateDetails(app, host, b.id, { meeting_type: 'CLIENT', client_name: 'Contoso' });
  assert.deepEqual([out.meeting_type, out.client_name], ['CLIENT', 'Contoso']);
  const before = outbox(app, 'DETAILS_CHANGED').length;
  await svc.updateDetails(app, host, b.id, { title: 'Sync', purpose: 'Weekly sync' });
  assert.equal(outbox(app, 'DETAILS_CHANGED').length, before);
  await assert.rejects(svc.updateDetails(app, host, b.id, { title: '   ' }), { status: 400 });
});

test('only the host or an admin may edit details', async () => {
  const { svc, app, meeting } = await setup();
  const b = await svc.createBooking(app, host, req(meeting, '10:00', 30, [A.email]));
  await assert.rejects(svc.updateDetails(app, A, b.id, { title: 'Hijack' }), { status: 403 });
  const out = await svc.updateDetails(app, admin, b.id, { title: 'Fixed by admin' });
  assert.equal(out.title, 'Fixed by admin');
});

test('someone who declined can be re-invited: invited again, time held, one row, fresh invitation', async () => {
  const { svc, app, meeting } = await setup();
  const b = await svc.createBooking(app, host, req(meeting, '10:00', 60, [A.email, B.email]));
  await svc.respond(app, B, b.id, { response: 'DECLINED' });
  const out = await svc.reinvite(app, host, b.id, { email: B.email });
  const mine = rows(app, b.id, B.email);
  assert.equal(mine.length, 1, 'no duplicate row');
  assert.deepEqual([mine[0].status, mine[0].response], ['CONFIRMED', 'INVITED']);
  assert.equal(app.tables.Bookings.find((x) => x.ROWID === b.id).headcount, 3);
  assert.equal(out.participants.find((p) => p.email === B.email).response, 'INVITED');
  const [n] = outbox(app, 'REINVITED');
  assert.equal(n.payload.email, B.email);
  await svc.respond(app, B, b.id, { response: 'ACCEPTED' }); // B can answer the new invitation
  assert.equal(rows(app, b.id, B.email)[0].response, 'ACCEPTED');
});

test('re-inviting checks the person is free and that they had declined', async () => {
  const { svc, app, meeting, sales } = await setup();
  const b = await svc.createBooking(app, host, req(meeting, '10:00', 60, [A.email, B.email]));
  await svc.respond(app, B, b.id, { response: 'DECLINED' });
  await svc.createBooking(app, B, req(sales, '10:00', 30)); // B booked something else meanwhile
  await assert.rejects(svc.reinvite(app, host, b.id, { email: B.email }), { status: 409 });
  assert.equal(rows(app, b.id, B.email)[0].status, 'DECLINED');
  await assert.rejects(svc.reinvite(app, host, b.id, { email: A.email }), { status: 400 }); // never declined
  await assert.rejects(svc.reinvite(app, A, b.id, { email: B.email }), { status: 403 });
});

test('adding a declined person back through People reuses their row (no duplicate)', async () => {
  const { svc, app, meeting } = await setup();
  const b = await svc.createBooking(app, host, req(meeting, '10:00', 60, [A.email, B.email]));
  await svc.respond(app, B, b.id, { response: 'DECLINED' });
  await svc.updateParticipants(app, host, b.id, { participants: [A.email, B.email] });
  const mine = rows(app, b.id, B.email);
  assert.equal(mine.length, 1);
  assert.deepEqual([mine[0].status, mine[0].response], ['CONFIRMED', 'INVITED']);
});

test('the agenda lists declined people so the host can re-invite them', async () => {
  const { svc, app, meeting } = await setup();
  const b = await svc.createBooking(app, host, req(meeting, '10:00', 60, [A.email, B.email]));
  await svc.respond(app, B, b.id, { response: 'DECLINED' });
  const [mine] = (await svc.myBookings(app, host)).filter((x) => x.id === b.id);
  assert.deepEqual(mine.declined.map((p) => p.email), [B.email]);
});
