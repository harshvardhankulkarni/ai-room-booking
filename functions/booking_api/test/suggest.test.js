const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeApp } = require('./fakeCatalyst');
const catalystSdk = require('zcatalyst-sdk-node');
const { listRooms } = require('../services/roomService');
const { nowIST, addMinutes } = require('../lib/time');

const tomorrow = require('./helpers').nextWorkday();
const me = { email: 'org@example.com', name: 'Organizer', isAdmin: false };

function fresh() {
  for (const m of ['../services/userService', '../services/suggestService', '../services/bookingService']) {
    delete require.cache[require.resolve(m)];
  }
  return { svc: require('../services/bookingService'), suggest: require('../services/suggestService') };
}

async function setup() {
  const app = createFakeApp();
  for (const p of ['org', 'a', 'b', 'c']) {
    await app.datastore().table('OrgUsers').insertRow({ email: `${p}@example.com`, full_name: p.toUpperCase(), is_active: true });
  }
  const rooms = await listRooms(app);
  return { app, meeting: rooms.find((r) => r.name === 'Meeting Room'), sales: rooms.find((r) => r.name === 'Sales Cabin') };
}
const booking = (room, start, duration, extra = {}) => ({
  room_id: room.id, date: tomorrow, start, duration_minutes: duration, title: 'T', meeting_type: 'INTERNAL', purpose: 'P', participants: [], ...extra,
});

test('free slot → available, no suggestions', async () => {
  const { svc, suggest } = fresh();
  const { app, meeting } = await setup();
  const r = await suggest.check(app, me, { room_id: meeting.id, date: tomorrow, start: '10:00', duration_minutes: 60 });
  assert.equal(r.available, true);
  assert.deepEqual(r.suggestions, []);
  assert.ok(svc);
});

test('booked slot → conflict + next best: same room later, other room same time', async () => {
  const { svc, suggest } = fresh();
  const { app, meeting } = await setup();
  const other = { email: 'b@example.com', name: 'B', isAdmin: false };
  await svc.createBooking(app, other, booking(meeting, '10:00', 60));
  const r = await suggest.check(app, me, { room_id: meeting.id, date: tomorrow, start: '10:00', duration_minutes: 60 });
  assert.equal(r.available, false);
  assert.equal(r.conflict.type, 'room');
  assert.match(r.conflict.message, /booked 10:00–11:00 by B/);
  const labels = r.suggestions.map((s) => `${s.room_name} ${s.start} (${s.label})`);
  assert.deepEqual(labels, [
    'Meeting Room 11:00 (60 min later)',
    'Sales Cabin 10:00 (Sales Cabin, same time)',
    'Meeting Room 09:00 (60 min earlier)',
  ]);
});

test('suggestions skip times when a participant is busy elsewhere', async () => {
  const { svc, suggest } = fresh();
  const { app, meeting, sales } = await setup();
  const b = { email: 'b@example.com', name: 'B', isAdmin: false };
  const c = { email: 'c@example.com', name: 'C', isAdmin: false };
  await svc.createBooking(app, b, booking(meeting, '10:00', 60));
  await svc.createBooking(app, c, booking(sales, '10:00', 120, { participants: ['a@example.com'] })); // A busy 10–12
  const r = await suggest.check(app, me, {
    room_id: meeting.id, date: tomorrow, start: '10:00', duration_minutes: 60, participants: 'a@example.com',
  });
  assert.ok(r.suggestions.length > 0);
  for (const s of r.suggestions) {
    const start = Number(s.start.slice(0, 2)) * 60 + Number(s.start.slice(3));
    assert.ok(s.date !== tomorrow || start + 60 <= 600 || start >= 720, `A is busy 10–12 but got ${s.start}`);
  }
});

test('room too small for the group is never suggested', async () => {
  const { suggest } = fresh();
  const { app, meeting, sales } = await setup();
  await app.datastore().table('Rooms').updateRow({ ROWID: sales.id, max_people: 2 });
  const r = await suggest.check(app, me, {
    date: tomorrow, duration_minutes: 30, participants: 'a@example.com,b@example.com', limit: 5,
  });
  assert.ok(r.suggestions.every((s) => s.room_id === meeting.id));
  assert.equal(r.suggestions[0].start, '09:00'); // no start given → earliest free
});

test('fully booked day rolls over to the next working day', async () => {
  const { svc, suggest } = fresh();
  const { app, meeting, sales } = await setup();
  let i = 0;
  for (const room of [meeting, sales]) {
    // Office day 09:00–20:00: five 2-hour blocks and a final hour.
    for (const [h, mins] of [[9, 120], [11, 120], [13, 120], [15, 120], [17, 120], [19, 60]]) {
      const owner = { email: `owner${i}@example.com`, name: `Owner ${i}`, isAdmin: false };
      await svc.createBooking(app, owner, booking(room, `${String(h).padStart(2, '0')}:00`, mins));
      i += 1;
    }
  }
  const r = await suggest.check(app, me, { room_id: meeting.id, date: tomorrow, start: '10:00', duration_minutes: 60 });
  assert.equal(r.available, false);
  assert.ok(r.suggestions.length > 0 && r.suggestions.every((s) => s.date > tomorrow));
  assert.equal(r.suggestions[0].start, '10:00');
});

test('bot caller: valid key + org user acts as that user; bad key or unknown user rejected', async () => {
  process.env.BOT_API_KEY = 'test-secret-key';
  delete require.cache[require.resolve('../lib/config')];
  delete require.cache[require.resolve('../lib/auth')];
  const { attachUser } = require('../lib/auth');
  const { app } = await setup();
  const original = catalystSdk.initialize;
  catalystSdk.initialize = () => app;
  const call = async (headers) => {
    const req = { get: (h) => headers[h.toLowerCase()] };
    let status = 200;
    const res = { status(s) { status = s; return { json: () => {} }; } };
    await attachUser(req, res, () => {});
    return { status, user: req.user };
  };
  try {
    const ok = await call({ 'x-bot-key': 'test-secret-key', 'x-acting-user': 'A@example.com', 'x-client': 'cliq-bot' });
    assert.equal(ok.status, 200);
    assert.deepEqual([ok.user.email, ok.user.isAdmin, ok.user.via], ['a@example.com', false, 'cliq-bot']);
    assert.equal((await call({ 'x-bot-key': 'wrong-secret-key', 'x-acting-user': 'a@example.com' })).status, 401);
    assert.equal((await call({ 'x-bot-key': 'test-secret-key', 'x-acting-user': 'ghost@example.com' })).status, 401);
  } finally {
    catalystSdk.initialize = original;
    delete process.env.BOT_API_KEY;
    delete require.cache[require.resolve('../lib/config')];
  }
});
