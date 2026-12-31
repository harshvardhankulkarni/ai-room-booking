// "In a meeting" in Zoho Cliq: while a meeting runs, the host and everyone who accepted show a busy
// Cliq status ("In a meeting: Meeting Room until 11:00") that clears itself at the end. Ending early,
// cancelling, being released or leaving clears it at once. Set with each person's own Zoho account.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeApp } = require('../../booking_api/test/fakeCatalyst');
const cliq = require('../channels/cliq');
const mail = require('../channels/mail');
const calendar = require('../channels/calendar');
const zmeeting = require('../channels/zmeeting');
const crm = require('../channels/crm');
const userAuth = require('../zohoUserAuth');
const cliqStatus = require('../channels/cliqstatus');

cliq.sendDM = async () => {};
mail.send = async () => {};
crm.applies = () => false;
calendar.enabled = () => false;
zmeeting.applies = () => false;
let connected = new Set();
userAuth.accessFor = async (app, email) => (connected.has(email) ? { key: `user:${email}`, email, headers: { Authorization: `Zoho-oauthtoken ${email}` } } : null);
const notifier = require('../index');

// IST "YYYY-MM-DD HH:MM:SS" n minutes from now, on a 5-minute boundary so times are readable.
const at = (n) => {
  const base = Math.floor(Date.now() / 300000) * 300000;
  return new Date(base + (330 + n) * 60000).toISOString().slice(0, 19).replace('T', ' ');
};
const epoch = (stamp) => Date.parse(`${stamp.replace(' ', 'T')}Z`) - 330 * 60000;

function fakeCliq(t) {
  const calls = [];
  t.mock.method(global, 'fetch', async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', who: (init.headers || {}).Authorization, body: init.body ? JSON.parse(init.body) : null });
    return { ok: true, status: 204, text: async () => '' };
  });
  return calls;
}

async function seed({ start = at(-10), end = at(50), extra = {} } = {}) {
  const app = createFakeApp();
  const t = (n) => app.datastore().table(n);
  const room = await t('Rooms').insertRow({ name: 'Meeting Room', max_people: 10, is_active: true });
  const b = await t('Bookings').insertRow({
    room_id: room.ROWID, title: 'Plan', meeting_type: 'INTERNAL', purpose: 'P', organizer_email: 'asha.rao@example.com', organizer_name: 'Asha',
    start_time: start, end_time: end, duration_minutes: 60, status: 'CONFIRMED', checked_in: true, reminder_sent: true, end_prompt_for: end, ...extra,
  });
  for (const [e, role, response, left] of [
    ['asha.rao@example.com', 'ORGANIZER', 'ACCEPTED', ''],
    ['maya.iyer@example.com', 'CO_PARTNER', 'ACCEPTED', ''],
    ['b@example.com', 'CO_PARTNER', 'INVITED', ''],
    ['c@example.com', 'CO_PARTNER', 'ACCEPTED', at(-5)],
  ]) await t('BookingParticipants').insertRow({ booking_id: b.ROWID, user_email: e, user_name: e, role, response, status: 'CONFIRMED', left_at: left || null });
  return { app, id: b.ROWID, booking: () => app.tables.Bookings.find((x) => x.ROWID === b.ROWID) };
}

test('the channel sets a busy Cliq status that expires at the given time, with the person\'s own account', async (t) => {
  connected = new Set(['maya.iyer@example.com']);
  const calls = fakeCliq(t);
  assert.equal(await cliqStatus.set({}, 'maya.iyer@example.com', 'In a meeting: Meeting Room until 11:00', 1800000000000), true);
  assert.deepEqual(calls[0], {
    url: 'https://cliq.zoho.in/api/v2/statuses/ephemeral', method: 'PUT', who: 'Zoho-oauthtoken maya.iyer@example.com',
    body: { code: 'busy', message: 'In a meeting: Meeting Room until 11:00', expiry: 1800000000000 },
  });
  assert.equal(await cliqStatus.clear({}, 'maya.iyer@example.com'), true);
  assert.equal(calls[1].method, 'DELETE');
  assert.equal(await cliqStatus.set({}, 'nobody@example.com', 'x', 1), false, 'not connected: nothing to do');
  assert.equal(calls.length, 2);
});

test('a running meeting: host and people who accepted show "In a meeting" until the end, once', async (t) => {
  connected = new Set(['asha.rao@example.com', 'maya.iyer@example.com', 'b@example.com', 'c@example.com']);
  const s = await seed();
  const calls = fakeCliq(t);
  await notifier.runAll(s.app);
  const puts = calls.filter((c) => c.method === 'PUT' && /statuses\/ephemeral/.test(c.url));
  assert.deepEqual(puts.map((c) => c.who).sort(), ['Zoho-oauthtoken asha.rao@example.com', 'Zoho-oauthtoken maya.iyer@example.com'],
    'not the person who has not answered, nor the one who left');
  const end = s.booking().end_time;
  assert.deepEqual(puts[0].body, { code: 'busy', message: `In a meeting: Meeting Room until ${end.slice(11, 16)}`, expiry: epoch(end) });
  calls.length = 0;
  await notifier.runAll(s.app);
  assert.equal(calls.filter((c) => /statuses/.test(c.url)).length, 0, 'not set again on the next run');
});

test('an extended meeting moves the status to the new end time', async (t) => {
  connected = new Set(['asha.rao@example.com']);
  const s = await seed();
  const calls = fakeCliq(t);
  await notifier.runAll(s.app);
  const later = at(65);
  await s.app.datastore().table('Bookings').updateRow({ ROWID: s.id, end_time: later, end_prompt_for: later });
  calls.length = 0;
  await notifier.runAll(s.app);
  const put = calls.find((c) => c.method === 'PUT' && /statuses/.test(c.url));
  assert.equal(put.body.expiry, epoch(later));
  assert.match(put.body.message, new RegExp(`until ${later.slice(11, 16)}$`));
});

test('a meeting that has not started yet sets no status', async (t) => {
  connected = new Set(['asha.rao@example.com']);
  const s = await seed({ start: at(10), end: at(40), extra: { checked_in: false, reminder_sent: true } });
  const calls = fakeCliq(t);
  await notifier.runAll(s.app);
  assert.equal(calls.filter((c) => /statuses/.test(c.url)).length, 0);
});

for (const [name, type, payload] of [
  ['ended early', 'MEETING_ENDED', { by: 'Asha', ended_at: '10:30' }],
  ['cancelled', 'BOOKING_CANCELLED', { by: 'Asha' }],
]) {
  test(`meeting ${name}: everyone's "In a meeting" status is cleared right away`, async (t) => {
    connected = new Set(['asha.rao@example.com', 'maya.iyer@example.com']);
    const s = await seed();
    const calls = fakeCliq(t);
    await notifier.runAll(s.app);
    calls.length = 0;
    await notifier.handle(s.app, { type, booking_id: s.id }, payload);
    const dels = calls.filter((c) => c.method === 'DELETE' && /statuses\/ephemeral/.test(c.url)).map((c) => c.who).sort();
    assert.deepEqual(dels, ['Zoho-oauthtoken asha.rao@example.com', 'Zoho-oauthtoken maya.iyer@example.com']);
  });
}

test('someone leaves the meeting: only their status is cleared', async (t) => {
  connected = new Set(['asha.rao@example.com', 'maya.iyer@example.com']);
  const s = await seed();
  const calls = fakeCliq(t);
  await notifier.runAll(s.app);
  calls.length = 0;
  await notifier.handle(s.app, { type: 'PARTICIPANT_LEFT', booking_id: s.id }, { email: 'maya.iyer@example.com', name: 'Maya', left_at: '10:30' });
  const dels = calls.filter((c) => c.method === 'DELETE' && /statuses/.test(c.url)).map((c) => c.who);
  assert.deepEqual(dels, ['Zoho-oauthtoken maya.iyer@example.com']);
});

test('a Cliq status failure never stops the reminders and other messages', async (t) => {
  connected = new Set(['asha.rao@example.com']);
  const s = await seed();
  t.mock.method(global, 'fetch', async () => ({ ok: false, status: 401, text: async () => '{"code":"oauth_scope_mismatch"}' }));
  await notifier.runAll(s.app); // must not throw
  assert.equal(s.booking().status, 'CONFIRMED');
});
