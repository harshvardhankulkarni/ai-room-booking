// A connected organizer's bookings are created with their own Zoho account: the event is in their
// calendar (they are the organizer) and they host the Zoho Meeting. Not connected = shared connection.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeApp } = require('../../booking_api/test/fakeCatalyst');
const cliq = require('../channels/cliq');
const mail = require('../channels/mail');
const calendar = require('../channels/calendar');
const zmeeting = require('../channels/zmeeting');
const crm = require('../channels/crm');
const userAuth = require('../zohoUserAuth');

const log = [];
cliq.sendDM = async () => {};
mail.send = async () => {};
crm.applies = () => false;
calendar.enabled = () => true;
calendar.createEvent = async (app, b, room, emails, auth) => { log.push(['cal.create', auth && auth.key, emails]); return { uid: 'ev@zoho.in', etag: '1' }; };
calendar.updateEvent = async (app, b, room, emails, auth) => { log.push(['cal.update', auth && auth.key, emails]); return { uid: 'ev@zoho.in', etag: '2' }; };
calendar.deleteEvent = async (app, b, auth) => { log.push(['cal.delete', auth && auth.key]); };
zmeeting.applies = (b) => b.online_mode === 'ZOHO';
zmeeting.create = async (app, b, room, emails, zuid, auth) => { log.push(['meet.create', auth && auth.key, zuid]); return { key: 'mk', link: 'https://meet.zoho.in/x' }; };
zmeeting.update = async (app, b, room, emails, zuid, auth) => { log.push(['meet.update', auth && auth.key]); };
zmeeting.remove = async (app, b, auth) => { log.push(['meet.remove', auth && auth.key]); };
let connected = new Set();
userAuth.accessFor = async (app, email) => (connected.has(email) ? { key: `user:${email}`, email, zuid: '900', headers: { Authorization: 'Zoho-oauthtoken T' } } : null);
const notifier = require('../index');

async function seed(extra = {}) {
  const app = createFakeApp();
  const t = (n) => app.datastore().table(n);
  const room = await t('Rooms').insertRow({ name: 'Meeting Room', max_people: 10, is_active: true });
  const b = await t('Bookings').insertRow({
    room_id: room.ROWID, title: 'Plan', meeting_type: 'INTERNAL', purpose: 'P', organizer_email: 'ravi@example.com', organizer_name: 'Ravi',
    start_time: '2026-10-20 10:00:00', end_time: '2026-10-20 11:00:00', duration_minutes: 60, status: 'CONFIRMED', online_mode: 'ZOHO', ...extra,
  });
  for (const [e, role] of [['ravi@example.com', 'ORGANIZER'], ['a@example.com', 'CO_PARTNER']]) {
    await t('BookingParticipants').insertRow({ booking_id: b.ROWID, user_email: e, user_name: e, role, status: 'CONFIRMED' });
  }
  return { app, id: b.ROWID, row: () => app.tables.Bookings.find((x) => x.ROWID === b.ROWID) };
}
const run = async (type, s, payload = {}) => { log.length = 0; await notifier.handle(s.app, { type, booking_id: s.id }, payload); return payload; };

test('connected organizer, no online meeting: the event is in their own calendar; remembered for later changes', async () => {
  connected = new Set(['ravi@example.com']);
  const s = await seed({ online_mode: 'NONE' });
  await run('BOOKING_CONFIRMED', s);
  const create = log.find((l) => l[0] === 'cal.create');
  assert.equal(create[1], 'user:ravi@example.com');
  assert.deepEqual(create[2], ['a@example.com'], 'organizer owns the event, so only the others are invited');
  assert.equal(s.row().calendar_owner, 'ravi@example.com');
  await run('BOOKING_RESCHEDULED', s, { by: 'Ravi', from: { date: '2026-10-20', start: '09:00', end: '10:00' } });
  assert.deepEqual(log.filter((l) => l[0].endsWith('update')).map((l) => l[1]), ['user:ravi@example.com']);
  await run('BOOKING_CANCELLED', s, { by: 'Ravi' });
  assert.deepEqual(log.filter((l) => /delete|remove/.test(l[0])).map((l) => l[1]), ['user:ravi@example.com']);
});

test('connected organizer with a Zoho Meeting: they host it, it is the only calendar entry, and it follows changes', async () => {
  connected = new Set(['ravi@example.com']);
  const s = await seed();
  await run('BOOKING_CONFIRMED', s);
  assert.equal(log.find((l) => l[0] === 'meet.create')[1], 'user:ravi@example.com');
  assert.equal(log.filter((l) => l[0] === 'cal.create').length, 0, 'Zoho Meeting already adds it to Zoho Calendar');
  assert.equal(s.row().meeting_owner, 'ravi@example.com');
  await run('BOOKING_RESCHEDULED', s, { by: 'Ravi', from: { date: '2026-10-20', start: '09:00', end: '10:00' } });
  assert.deepEqual(log.filter((l) => l[0].endsWith('update')).map((l) => l[0] + ':' + l[1]), ['meet.update:user:ravi@example.com']);
  await run('BOOKING_CANCELLED', s, { by: 'Ravi' });
  assert.deepEqual(log.filter((l) => /delete|remove/.test(l[0])).map((l) => l[0] + ':' + l[1]), ['meet.remove:user:ravi@example.com']);
});

test('organizer not connected: the shared connection is used, as before', async () => {
  connected = new Set();
  const s = await seed({ online_mode: 'NONE' });
  await run('BOOKING_CONFIRMED', s);
  const create = log.find((l) => l[0] === 'cal.create');
  assert.equal(create[1], undefined);
  assert.deepEqual(create[2], ['ravi@example.com', 'a@example.com']);
  assert.deepEqual([s.row().calendar_owner || '', s.row().meeting_owner || ''], ['', '']);
});

test('the event stays with whoever created it: a later host change or disconnect does not switch accounts silently', async (t) => {
  connected = new Set(['ravi@example.com']);
  const s = await seed({ online_mode: 'NONE' });
  await run('BOOKING_CONFIRMED', s);
  connected = new Set(); // Ravi disconnected
  t.mock.method(console, 'error', () => {});
  const p = await run('MEETING_EXTENDED', s, { by: 'Ravi' });
  assert.equal(log.filter((l) => l[0] === 'cal.update').length, 0, 'not edited with another account');
  assert.match(p.failed.calendar, /ravi@example\.com.*Zoho account/);
});

test('if the organizer\'s own account cannot create it (e.g. no Zoho Meeting licence), the shared account is used instead', async (t) => {
  connected = new Set(['ravi@example.com']);
  const s = await seed();
  t.mock.method(zmeeting, 'create', async (app, b, room, emails, zuid, auth) => {
    log.push(['meet.create', auth && auth.key]);
    if (auth) throw new Error('POST sessions.json → 403: no licence');
    return { key: 'mk2', link: 'https://meet.zoho.in/shared' };
  });
  t.mock.method(console, 'error', () => {});
  const p = await run('BOOKING_CONFIRMED', s);
  assert.deepEqual(log.filter((l) => l[0] === 'meet.create').map((l) => l[1]), ['user:ravi@example.com', undefined]);
  assert.deepEqual([s.row().meeting_link, s.row().meeting_owner], ['https://meet.zoho.in/shared', '']);
  assert.match(p.fallback.zmeeting, /no licence/);
});
