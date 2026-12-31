// Every API endpoint, called over HTTP like the website does, as App Users and as an App Administrator.
// Any 500 ("Something went wrong") fails the test immediately.
const test = require('node:test');
const assert = require('node:assert/strict');
const catalyst = require('zcatalyst-sdk-node');
const { createFakeApp } = require('./fakeCatalyst');
const { nextWorkday } = require('./helpers');

const PEOPLE = {
  org: { email_id: 'org@example.com', first_name: 'Olivia', last_name: 'Organizer', zuid: 11, role_details: { role_name: 'App User' } },
  a: { email_id: 'a@example.com', first_name: 'Arun', last_name: 'A', zuid: 12, role_details: { role_name: 'App User' } },
  b: { email_id: 'b@example.com', first_name: 'Bina', last_name: 'B', zuid: 13, role_details: { role_name: 'App User' } },
  boss: { email_id: 'boss@example.com', first_name: 'Boss', last_name: 'Admin', zuid: 14, role_details: { role_name: 'App Administrator' } },
};
const day = nextWorkday(2);
const atIST = (hhmm) => Date.parse(`${day}T${hhmm}:00Z`) - 330 * 60000;

let base;
let server;
let data;
const calls = [];

test.before(async () => {
  data = createFakeApp();
  for (const p of Object.values(PEOPLE)) {
    await data.datastore().table('OrgUsers').insertRow({ email: p.email_id, full_name: `${p.first_name} ${p.last_name}`, zuid: String(p.zuid), is_active: true });
  }
  // Data Store calls use the app (admin) scope; identity comes from the caller's own session.
  catalyst.initialize = (req, opts = {}) => (opts.scope === 'admin' ? data : {
    userManagement: () => ({ getCurrentUser: async () => PEOPLE[req.headers['x-test-user']] || null }),
  });
  const app = require('../index');
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server && server.close());

async function call(who, method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(who ? { 'x-test-user': who } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch (e) { json = text; }
  calls.push(`${res.status} ${who || 'anon'} ${method} ${path}`);
  assert.notEqual(res.status, 500, `${who} ${method} ${path} → 500: ${text}`);
  return { status: res.status, body: json };
}
const ok = async (...a) => {
  const r = await call(...a);
  assert.ok(r.status < 300, `${a[0]} ${a[1]} ${a[2]} → ${r.status}: ${JSON.stringify(r.body)}`);
  return r.body;
};
const refused = async (status, ...a) => {
  const r = await call(...a);
  assert.equal(r.status, status, `${a[0]} ${a[1]} ${a[2]} should be ${status}: ${JSON.stringify(r.body)}`);
  return r.body;
};
const req = (room, start, mins, extra = {}) => ({
  room_id: room.id, date: day, start, duration_minutes: mins, title: 'Sprint review', meeting_type: 'INTERNAL', purpose: 'Review', participants: [], ...extra,
});

test('not signed in: every endpoint answers 401', async () => {
  for (const p of ['/me', '/rooms', '/bookings/me', '/admin/rooms']) await refused(401, null, 'GET', p);
});

test('App User: read pages, book, invite, reschedule, run, extend, leave, hand over, end, cancel', async (t) => {
  const me = await ok('org', 'GET', '/me');
  assert.equal(me.isAdmin, false);
  const rooms = await ok('org', 'GET', '/rooms');
  const meeting = rooms.find((r) => r.name === 'Meeting Room');
  const sales = rooms.find((r) => r.name === 'Sales Cabin');
  await ok('org', 'GET', `/availability?date=${day}`);
  await ok('org', 'GET', `/availability/check?room_id=${meeting.id}&date=${day}&start=10:00&duration_minutes=30`);
  await ok('org', 'GET', `/availability/range?from=${day}&days=7`);
  await ok('org', 'GET', '/users?q=ar');
  await ok('org', 'GET', '/holidays');
  await ok('org', 'GET', '/bookings/me');
  await ok('org', 'GET', `/reports/time-spent?from=${day}&to=${day}`);
  await ok('org', 'GET', `/reports/time-spent.csv?from=${day}&to=${day}`);
  await ok('org', 'GET', '/setup-check');

  // Book with a participant; the participant answers for themselves.
  const b = await ok('org', 'POST', '/bookings', req(meeting, '10:00', 30, { participants: ['a@example.com'] }));
  assert.equal(b.status, 'CONFIRMED');
  await refused(409, 'b', 'POST', '/bookings', req(meeting, '10:00', 30)); // slot is taken: clear refusal, not 500
  await ok('a', 'POST', `/bookings/${b.id}/respond`, { response: 'ACCEPTED' });
  await ok('org', 'PATCH', `/bookings/${b.id}/participants`, { participants: ['a@example.com', 'b@example.com'] });
  await ok('b', 'POST', `/bookings/${b.id}/respond`, { response: 'ACCEPTED' });
  await refused(403, 'a', 'DELETE', `/bookings/${b.id}`); // a participant can't cancel the host's meeting
  await refused(403, 'a', 'PATCH', `/bookings/${b.id}`, { start: '11:00' });
  await ok('org', 'PATCH', `/bookings/${b.id}`, { start: '10:30' }); // reschedule
  await refused(403, 'a', 'GET', '/admin/rooms');

  // During the meeting.
  t.mock.method(Date, 'now', () => atIST('10:35'));
  await ok('a', 'POST', `/bookings/${b.id}/confirm`);
  const ext = await ok('org', 'POST', `/bookings/${b.id}/extend`);
  assert.equal(ext.end, '11:15');
  await refused(403, 'a', 'POST', `/bookings/${b.id}/extend`);
  await ok('a', 'POST', `/bookings/${b.id}/leave`);
  await ok('org', 'POST', `/bookings/${b.id}/transfer`, { new_host: 'b@example.com', leave: true });
  await ok('b', 'POST', `/bookings/${b.id}/extend`); // the new host can extend
  await ok('b', 'POST', `/bookings/${b.id}/end`);
  t.mock.restoreAll();

  // A second booking: cancel it; a repeating one: cancel the series.
  const c = await ok('org', 'POST', '/bookings', req(sales, '15:00', 30));
  await ok('org', 'DELETE', `/bookings/${c.id}`);
  const s = await ok('org', 'POST', '/bookings/series', req(sales, '16:00', 30, { repeat: { frequency: 'WEEKLY', count: 2 } }));
  assert.ok(s.created.length >= 1);
  await ok('org', 'DELETE', `/bookings/${s.created[0].id}?scope=series`);
  await ok('org', 'GET', '/bookings/me');
});

test('App User is refused every admin page with 403, never 500', async () => {
  const rooms = await ok('org', 'GET', '/rooms');
  const id = rooms[0].id;
  for (const [m, p, body] of [
    ['GET', '/admin/rooms'], ['POST', '/admin/rooms', { name: 'X' }], ['GET', `/admin/rooms/${id}/upcoming`], ['PUT', `/admin/rooms/${id}`, { name: 'Y' }],
    ['POST', `/admin/rooms/${id}/active`, { active: false }], ['DELETE', `/admin/rooms/${id}`], ['GET', '/admin/holidays'],
    ['POST', '/admin/holidays', { date: day, name: 'X' }], ['POST', '/admin/holidays/import', { holidays: [] }], ['DELETE', '/admin/holidays/1'],
    ['GET', '/admin/limits'], ['PUT', '/admin/limits', {}], ['GET', '/admin/audit'],
  ]) await refused(403, 'org', m, p, body);
});

test('App Administrator: rooms, holidays, limits, activity log, and managing other people\'s meetings', async () => {
  const me = await ok('boss', 'GET', '/me');
  assert.equal(me.isAdmin, true);
  const room = await ok('boss', 'POST', '/admin/rooms', { name: 'Board Room', location: 'Main office', floor: '2', max_people: 8, amenities: 'TV, Whiteboard', is_active: true });
  await ok('boss', 'GET', '/admin/rooms');
  await ok('boss', 'PUT', `/admin/rooms/${room.id}`, { name: 'Board Room', location: 'Mumbai office', floor: '3', max_people: 6, amenities: 'TV', is_active: true });
  const other = await ok('org', 'POST', '/bookings', req(room, '12:00', 30));
  assert.equal((await ok('boss', 'GET', `/admin/rooms/${room.id}/upcoming`)).count, 1);
  await ok('boss', 'PATCH', `/bookings/${other.id}`, { start: '12:30' }); // admin can move someone's meeting
  await ok('boss', 'POST', `/admin/rooms/${room.id}/active`, { active: false }); // cancels it, organizer told
  await ok('boss', 'POST', `/admin/rooms/${room.id}/active`, { active: true });
  await ok('boss', 'DELETE', `/admin/rooms/${room.id}`);

  const hol = await ok('boss', 'POST', '/admin/holidays', { date: nextWorkday(20), name: 'Founders Day' });
  await ok('boss', 'POST', '/admin/holidays/import', { holidays: [{ date: nextWorkday(30), name: 'Diwali' }] });
  await ok('boss', 'GET', '/admin/holidays');
  await ok('boss', 'DELETE', `/admin/holidays/${hol[0].id}`);
  await ok('boss', 'GET', '/admin/limits');
  await ok('boss', 'PUT', '/admin/limits', { max_hours_per_week: 10, max_future_bookings: 20 });
  await ok('boss', 'PUT', '/admin/limits', { max_hours_per_week: 0, max_future_bookings: 0 });
  await ok('boss', 'GET', '/admin/audit');
  await ok('boss', 'GET', `/reports/time-spent?from=${day}&to=${day}`);

  const rooms = await ok('boss', 'GET', '/rooms');
  const x = await ok('a', 'POST', '/bookings', req(rooms[0], '17:00', 30));
  await ok('boss', 'DELETE', `/bookings/${x.id}`); // admin cancels someone else's meeting
});

test('summary: no request anywhere returned 500', () => {
  assert.ok(calls.length > 60, `${calls.length} calls made`);
  assert.equal(calls.filter((c) => c.startsWith('500')).length, 0);
});

test('Zoho accounts: admin registers the client; people see status and get a connect link; callback returns to the app', async () => {
  await refused(403, 'a', 'GET', '/admin/zoho-oauth');
  await refused(403, 'a', 'PUT', '/admin/zoho-oauth', { client_id: 'x', client_secret: 'y' });
  const before = await ok('a', 'GET', '/me/zoho');
  assert.equal(before.available, false);
  await refused(400, 'a', 'POST', '/me/zoho/connect');
  const saved = await ok('boss', 'PUT', '/admin/zoho-oauth', { client_id: '1000.CID', client_secret: 'top-secret' });
  assert.equal(saved.has_secret, true);
  assert.ok(!JSON.stringify(saved).includes('top-secret'), 'secret never returned');
  assert.match(saved.redirect_uri, /\/server\/booking_api\/oauth\/zoho\/callback$/);
  const link = await ok('a', 'POST', '/me/zoho/connect');
  assert.match(link.url, /^https:\/\/accounts\.zoho\.in\/oauth\/v2\/auth\?/);
  const res = await fetch(`${base}/oauth/zoho/callback?error=access_denied`, { headers: { 'x-test-user': 'a' }, redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.match(res.headers.get('location'), /\/app\/meetings\?zoho_error=[^#]+$/);
  const gone = await ok('a', 'DELETE', '/me/zoho');
  assert.equal(gone.connected, false);
});

test('Cliq endpoints (/bookroom form + submit, Rooms widget) answer in Cliq\'s format; signed-out callers are refused', async () => {
  const form = await ok('org', 'GET', `/cliq/bookroom/form?text=${encodeURIComponent(`${day} 4pm 45m Cliq review`)}`);
  assert.equal(form.type, 'form');
  const v = Object.fromEntries(form.inputs.map((i) => [i.name, i.value]));
  assert.deepEqual([v.title, v.date, v.start, v.duration], ['Cliq review', day, '16:00', '45']);
  const booked = await ok('org', 'POST', '/cliq/bookroom/submit', {
    values: {
      title: 'Cliq review', date: day, start: { label: '16:00', value: '16:00' }, duration: { label: '45 min', value: '45' }, room: { label: 'Any free room', value: 'any' },
      people: [{ label: 'Arun', value: '12' }], meeting_type: { label: 'Internal', value: 'INTERNAL' }, purpose: 'Booked from Cliq', online: false,
    },
  });
  assert.match(booked.text, /^✅ Booked/, JSON.stringify(booked));
  assert.match(booked.text, /16:00–16:45, "Cliq review"\. 1 person is invited/);
  const mine = await ok('a', 'GET', '/cliq/widget?tab=mine');
  assert.match(mine.sections[0].elements.map((e) => e.text || '').join('\n'), /Cliq review[\s\S]*Waiting for your answer/);
  assert.equal((await ok('org', 'GET', '/cliq/widget')).type, 'applet');
  assert.equal((await ok('org', 'POST', '/cliq/widget/action', { id: 'book' })).type, 'form');
  await refused(400, 'org', 'POST', '/cliq/widget/action', { id: 'nope' });
  await refused(401, null, 'GET', '/cliq/widget');
});
