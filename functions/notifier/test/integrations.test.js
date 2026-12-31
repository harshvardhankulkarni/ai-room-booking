const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeApp } = require('../../booking_api/test/fakeCatalyst');
const cliq = require('../channels/cliq');
const mail = require('../channels/mail');
const calendar = require('../channels/calendar');
const crm = require('../channels/crm');
const zmeeting = require('../channels/zmeeting');
const reception = require('../channels/reception');

// Record every outgoing call instead of hitting Zoho.
const log = [];
cliq.sendDM = async (app, r, text) => { if (r.length) log.push(['cliq', r.map((x) => x.email).sort().join(','), text]); };
mail.send = async (app, to, subject) => { if (to.length) log.push(['mail', [...to].sort().join(','), subject]); };
calendar.enabled = () => true;
calendar.createEvent = async () => { log.push(['calendar.create']); return { uid: 'cal1', etag: 'e1' }; };
calendar.updateEvent = async () => { log.push(['calendar.update']); return { uid: 'cal1', etag: 'e2' }; };
calendar.deleteEvent = async () => { log.push(['calendar.delete']); };
crm.applies = (b) => b.meeting_type === 'CLIENT' && Boolean(b.crm_account_id);
crm.createEvent = async () => { log.push(['crm.create']); return 'crm1'; };
crm.updateEvent = async () => { log.push(['crm.update']); };
crm.deleteEvent = async () => { log.push(['crm.delete']); };
zmeeting.applies = (b) => b.is_hybrid === true;
zmeeting.create = async () => { log.push(['zmeeting.create']); return { key: 'mk1', link: 'https://meet.zoho.in/abc' }; };
zmeeting.update = async () => { log.push(['zmeeting.update']); };
zmeeting.remove = async () => { log.push(['zmeeting.remove']); };
reception.enabled = () => true;
reception.post = async (app, text) => { log.push(['reception', text]); };
const notifier = require('../index');

async function seed(extra = {}) {
  const app = createFakeApp();
  const t = (n) => app.datastore().table(n);
  const room = await t('Rooms').insertRow({ name: 'Sales Cabin', max_people: 10, is_active: true });
  const b = await t('Bookings').insertRow({
    room_id: room.ROWID, title: 'Pricing', meeting_type: 'CLIENT', client_name: 'Northwind', crm_account_id: '555', purpose: 'Contract',
    organizer_email: 'org@example.com', organizer_name: 'Org', start_time: '2026-10-08 10:00:00', end_time: '2026-10-08 11:00:00',
    duration_minutes: 60, status: 'CONFIRMED', is_hybrid: true, ...extra,
  });
  for (const [e, role] of [['org@example.com', 'ORGANIZER'], ['a@example.com', 'CO_PARTNER']]) {
    await t('BookingParticipants').insertRow({ booking_id: b.ROWID, user_email: e, user_name: e, role, status: 'CONFIRMED' });
  }
  return { app, id: b.ROWID, row: () => app.tables.Bookings.find((x) => x.ROWID === b.ROWID) };
}
const run = async (type, payload = {}, extra = {}) => {
  log.length = 0;
  const s = await seed(extra);
  await notifier.handle(s.app, { type, booking_id: s.id }, payload);
  return s;
};
const kinds = () => log.map((l) => l[0]);

test('online client booking: the Zoho Meeting is the calendar entry (no second event), CRM, messages carry the link, reception told', async () => {
  const s = await run('BOOKING_CONFIRMED');
  assert.deepEqual(kinds().slice(0, 2), ['zmeeting.create', 'crm.create']);
  assert.ok(!kinds().includes('calendar.create'), 'Zoho Meeting already puts it in Zoho Calendar');
  assert.deepEqual([s.row().meeting_link, s.row().crm_event_id, s.row().calendar_event_id || ''], ['https://meet.zoho.in/abc', 'crm1', '']);
  assert.ok(log.filter((l) => l[0] === 'cliq').every((l) => l[2].includes('https://meet.zoho.in/abc')));
  assert.match(log.find((l) => l[0] === 'reception')[1], /Visitor expected: Northwind · Sales Cabin/);
});

test('series occurrence (quiet): integrations run, no per-meeting people messages', async () => {
  await run('BOOKING_CONFIRMED', { quiet: true });
  assert.deepEqual(kinds(), ['zmeeting.create', 'crm.create']);
});

test('no online meeting, or the meeting could not be created: the app adds its own calendar event', async (t) => {
  await run('BOOKING_CONFIRMED', {}, { is_hybrid: false });
  assert.deepEqual(kinds().slice(0, 2), ['calendar.create', 'crm.create']);
  t.mock.method(zmeeting, 'create', async () => { log.push(['zmeeting.create']); throw new Error('Zoho Meeting down'); });
  t.mock.method(console, 'error', () => {});
  await run('BOOKING_CONFIRMED');
  assert.deepEqual(kinds().slice(0, 3), ['zmeeting.create', 'calendar.create', 'crm.create']);
});

test('rescheduled: everyone told old → new, all integrations updated', async () => {
  await run('BOOKING_RESCHEDULED', { by: 'Org', from: { room_name: 'Meeting Room', date: '2026-10-07', start: '09:00', end: '10:00' } },
    { calendar_event_id: 'cal1', crm_event_id: 'crm1', meeting_key: 'mk1' });
  assert.deepEqual(kinds().filter((k) => k.includes('.')), ['calendar.update', 'crm.update', 'zmeeting.update']);
  const msg = log.find((l) => l[0] === 'cliq');
  assert.equal(msg[1], 'a@example.com,org@example.com');
  assert.match(msg[2], /was Meeting Room, Wed 07 Oct 09:00–10:00/);
});

test('room disabled cancel: reason + alternatives in messages, integrations removed', async () => {
  await run('BOOKING_CANCELLED', {
    reason: 'ROOM_DISABLED', recipients: ['org@example.com', 'a@example.com'],
    suggestions: [{ room_name: 'Meeting Room', date: '2026-10-08', start: '10:00', end: '11:00' }],
  }, { calendar_event_id: 'cal1', crm_event_id: 'crm1', meeting_key: 'mk1' });
  assert.deepEqual(kinds().filter((k) => k.includes('.')), ['calendar.delete', 'crm.delete', 'zmeeting.remove']);
  assert.match(log.find((l) => l[0] === 'cliq')[2], /Sales Cabin is out of service.*Free alternatives: Meeting Room Thu 08 Oct 10:00–11:00/s);
});

test('extended / ended keep calendar + CRM in sync', async () => {
  await run('MEETING_EXTENDED', { by: 'Org' }, { calendar_event_id: 'cal1', crm_event_id: 'crm1' });
  assert.deepEqual(kinds().filter((k) => k.includes('.')), ['calendar.update', 'crm.update']);
  await run('MEETING_ENDED', { by: 'Org', freed_from: '10:30' }, { calendar_event_id: 'cal1', crm_event_id: 'crm1' });
  assert.deepEqual(kinds().filter((k) => k.includes('.')), ['calendar.update', 'crm.update']);
});

test('series confirmed: one summary to everyone with booked and skipped dates', async () => {
  await run('SERIES_CONFIRMED', { dates: ['2026-10-08', '2026-10-22'], skipped: [{ date: '2026-10-15', reason: 'Holiday: Diwali' }] });
  const msgs = log.filter((l) => l[0] === 'cliq');
  assert.equal(msgs.length, 1);
  assert.match(msgs[0][2], /Dates: Thu 08 Oct, Thu 22 Oct\nNot booked: Thu 15 Oct \(Holiday: Diwali\)/);
});

test('reception digest posts once per day', async (t) => {
  process.env.RECEPTION_DIGEST_TIME = '08:30';
  t.mock.method(Date, 'now', () => Date.parse('2026-10-08T03:30:00Z')); // 09:00 IST
  log.length = 0;
  const s = await seed();
  await notifier.receptionDigest(s.app);
  await notifier.receptionDigest(s.app);
  const posts = log.filter((l) => l[0] === 'reception');
  assert.equal(posts.length, 1);
  assert.match(posts[0][1], /Client visitors today \(1\):\n• Northwind · Sales Cabin · Thu 08 Oct, 10:00–11:00 IST · host Org \(2 people\)/);
});

test('zoho meeting time format', () => {
  assert.equal(zmeeting.meetingTime('2026-10-08 15:05:00'), 'Oct 08, 2026 03:05 PM');
  assert.equal(zmeeting.meetingTime('2026-01-02 00:30:00'), 'Jan 02, 2026 12:30 AM');
  assert.equal(zmeeting.meetingTime('2026-01-02 12:00:00'), 'Jan 02, 2026 12:00 PM');
});

test('zoho meeting invite: room people + external guests, co-hosts named, organizer hosts', async () => {
  const real = require('../channels/zmeeting');
  const s = real.session({
    title: 'Pricing', purpose: 'Contract', start_time: '2026-10-08 15:00:00', duration_minutes: 60,
    meeting_cohosts: '["a@example.com"]', meeting_guests: '["ceo@northwind.example"]',
  }, 'Sales Cabin', ['org@example.com', 'a@example.com'], '111');
  assert.equal(s.session.presenter, '111');
  assert.deepEqual(s.session.participants.map((p) => p.email), ['org@example.com', 'a@example.com', 'ceo@northwind.example']);
  assert.match(s.session.agenda, /Co-hosts: a@example.com/);
});

test('existing meeting link: shared in messages, nothing created or deleted in Zoho Meeting', async () => {
  const realApplies = zmeeting.applies;
  zmeeting.applies = (b) => b.online_mode === 'ZOHO';
  try {
    await run('BOOKING_CONFIRMED', {}, { is_hybrid: false, online_mode: 'EXISTING', meeting_link: 'https://meet.google.com/abc' });
    assert.ok(!kinds().includes('zmeeting.create'));
    assert.ok(log.filter((l) => l[0] === 'cliq').every((l) => l[2].includes('https://meet.google.com/abc')));
    await run('BOOKING_CANCELLED', { recipients: ['org@example.com'] }, { is_hybrid: false, online_mode: 'EXISTING', meeting_link: 'https://meet.google.com/abc' });
    assert.ok(!kinds().includes('zmeeting.remove'));
  } finally {
    zmeeting.applies = realApplies;
  }
});

test('invitation asks each person to accept or decline', async () => {
  await run('BOOKING_CONFIRMED');
  const invite = log.find((l) => l[0] === 'cliq' && l[1] === 'a@example.com');
  assert.match(invite[2], /invited you/);
  assert.match(invite[2], /Accept or decline/);
});

test('host hears each answer', async () => {
  await run('INVITE_RESPONSE', { email: 'a@example.com', name: 'A', response: 'DECLINED' });
  const msgs = log.filter((l) => l[0] === 'cliq');
  assert.deepEqual(msgs.map((m) => m[1]), ['org@example.com']);
  assert.match(msgs[0][2], /A declined/);
});

test('host hears when someone leaves early', async () => {
  await run('PARTICIPANT_LEFT', { email: 'a@example.com', name: 'A', left_at: '10:20' });
  const msgs = log.filter((l) => l[0] === 'cliq');
  assert.deepEqual(msgs.map((m) => m[1]), ['org@example.com']);
  assert.match(msgs[0][2], /A left .* at 10:20 IST/);
});

test('everyone hears about a new host', async () => {
  await run('HOST_CHANGED', { from: 'Org', to: 'A', to_email: 'a@example.com', left_at: '10:25', by: 'Org' });
  const msg = log.find((l) => l[0] === 'cliq');
  assert.equal(msg[1], 'a@example.com,org@example.com');
  assert.match(msg[2], /A is now the host/);
  assert.match(msg[2], /Org left at 10:25 IST/);
});

test('auto-release keeps declined answers as DECLINED', async (t) => {
  process.env.AUTO_RELEASE_MINUTES = '10';
  t.mock.method(Date, 'now', () => Date.parse('2026-10-08T04:52:00Z')); // 10:22 IST, booking 10:00–11:00 unconfirmed
  const s = await seed({ checked_in: false });
  await s.app.datastore().table('BookingParticipants').insertRow({ booking_id: s.id, user_email: 'no@example.com', role: 'CO_PARTNER', status: 'DECLINED' });
  await notifier.releaseUnconfirmed(s.app);
  assert.equal(s.row().status, 'RELEASED');
  assert.equal(s.app.tables.BookingParticipants.find((p) => p.user_email === 'no@example.com').status, 'DECLINED');
  delete process.env.AUTO_RELEASE_MINUTES;
});
