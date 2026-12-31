// Structured Cliq messages: a card with the meeting details and every person's answer, and buttons
// that record answers through the RoomBot function (roombookingreply).
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeApp } = require('../../booking_api/test/fakeCatalyst');
const cliq = require('../channels/cliq');
const mail = require('../channels/mail');

const sent = [];
cliq.sendDM = async (app, r, text, extra) => { if (r.length) sent.push({ to: r.map((x) => x.email).sort().join(','), text, extra: extra || {} }); };
const mails = [];
mail.send = async (app, to, subject) => { if (to.length) mails.push({ to: [...to].sort().join(','), subject }); };
process.env.CLIQ_FUNCTION_OWNER = 'owner@example.com';
process.env.AUTO_RELEASE_MINUTES = '15';
const notifier = require('../index');

const atIST = (stamp) => Date.parse(`${stamp.replace(' ', 'T')}Z`) - 330 * 60000;

async function seed(extra = {}) {
  const app = createFakeApp();
  const t = (n) => app.datastore().table(n);
  const room = await t('Rooms').insertRow({ name: 'Meeting Room', max_people: 10, is_active: true });
  const b = await t('Bookings').insertRow({
    room_id: room.ROWID, title: 'Design review', meeting_type: 'INTERNAL', purpose: 'Review mockups', organizer_email: 'org@example.com',
    organizer_name: 'Olivia', start_time: '2026-10-09 10:00:00', end_time: '2026-10-09 11:00:00', duration_minutes: 60, status: 'CONFIRMED',
    checked_in: false, ...extra,
  });
  for (const [e, n, role, response, status] of [
    ['org@example.com', 'Olivia', 'ORGANIZER', 'ACCEPTED', 'CONFIRMED'],
    ['a@example.com', 'Arun', 'CO_PARTNER', 'ACCEPTED', 'CONFIRMED'],
    ['b@example.com', 'Bina', 'CO_PARTNER', 'INVITED', 'CONFIRMED'],
    ['c@example.com', 'Chetan', 'CO_PARTNER', 'DECLINED', 'DECLINED'],
  ]) await t('BookingParticipants').insertRow({ booking_id: b.ROWID, user_email: e, user_name: n, role, response, status });
  return { app, id: b.ROWID };
}
const rows = (msg) => Object.assign({}, ...msg.extra.slides[0].data);
const reply = (msg) => (msg.extra.buttons || []).filter((x) => x.action.type === 'invoke.function');

test('invitation: a card with the details, each person\'s answer, and Accept / Decline that record the answer', async () => {
  const { app, id } = await seed();
  sent.length = 0;
  await notifier.handle(app, { type: 'BOOKING_CONFIRMED', booking_id: id }, {});
  const invite = sent.find((m) => m.to.includes('a@example.com'));
  assert.equal(invite.extra.card.title, 'Meeting invitation');
  const d = rows(invite);
  assert.equal(d.Meeting, 'Design review');
  assert.equal(d.Room, 'Meeting Room');
  assert.match(d.When, /10:00–11:00 IST/);
  assert.equal(d.Host, 'Olivia');
  assert.equal(d.People, 'Olivia (host), Arun (accepted), Bina (awaiting reply), Chetan (declined)');
  const [accept, decline] = reply(invite);
  assert.deepEqual([accept.label, accept.arguments, accept.key], ['Accept', { booking: String(id), answer: 'ACCEPTED' }, `ACCEPTED:${id}`]);
  assert.equal(decline.arguments.answer, 'DECLINED');
  assert.deepEqual(accept.action.data, { name: 'roombookingreply', owner: 'owner@example.com' });
  const host = sent.find((m) => m.to === 'org@example.com');
  assert.equal(host.extra.card.title, 'Room booked');
  assert.equal(reply(host).length, 0, 'the host has nothing to answer here');
});

test('the host is told each answer, with everyone\'s current status', async () => {
  const { app, id } = await seed();
  sent.length = 0;
  await notifier.handle(app, { type: 'INVITE_RESPONSE', booking_id: id }, { email: 'a@example.com', name: 'Arun', response: 'ACCEPTED' });
  const m = sent.find((x) => x.to === 'org@example.com');
  assert.equal(m.extra.card.title, 'Arun is joining');
  assert.match(rows(m).People, /Arun \(accepted\).*Bina \(awaiting reply\)/);
  sent.length = 0;
  await notifier.handle(app, { type: 'INVITE_RESPONSE', booking_id: id }, { email: 'c@example.com', name: 'Chetan', response: 'DECLINED' });
  assert.equal(sent.find((x) => x.to === 'org@example.com').extra.card.title, 'Chetan is not joining');
});

test('a changed time shows was and now', async () => {
  const { app, id } = await seed();
  sent.length = 0;
  await notifier.handle(app, { type: 'BOOKING_RESCHEDULED', booking_id: id }, {
    by: 'Olivia', from: { date: '2026-10-09', start: '09:00', end: '10:00', room_name: 'Sales Cabin' },
  });
  const m = sent[0];
  assert.equal(m.extra.card.title, 'Meeting time changed');
  assert.match(rows(m).Was, /Sales Cabin, .*09:00–10:00 IST/);
  assert.match(rows(m).Now, /Meeting Room, .*10:00–11:00 IST/);
});

test('after the start, the host is asked every 5 min (Cliq + email) until they answer; time counts from the start', async (t) => {
  const { app, id } = await seed();
  const now = (s) => { if (Date.now.mock) Date.now.mock.mockImplementation(() => atIST(s)); else t.mock.method(Date, 'now', () => atIST(s)); };
  const asks = () => sent.filter((m) => m.extra.card && m.extra.card.title === 'Is your meeting running?');

  sent.length = 0; mails.length = 0;
  now('2026-10-09 09:58:00');
  await notifier.confirmStart(app);
  assert.equal(asks().length, 0, 'not before the start');

  now('2026-10-09 10:00:30');
  await notifier.confirmStart(app);
  assert.equal(asks().length, 1);
  const ask = asks()[0];
  assert.equal(ask.to, 'org@example.com', 'only the host confirms');
  assert.match(ask.text, /time counts from 10:00/);
  assert.match(ask.text, /released at 10:15/);
  assert.deepEqual(reply(ask).map((x) => x.arguments.answer), ['START_YES', 'START_NO']);
  assert.ok(mails.some((m) => m.to === 'org@example.com' && /confirm/i.test(m.subject)), 'the same reminder goes by email');

  now('2026-10-09 10:03:00');
  await notifier.confirmStart(app);
  assert.equal(asks().length, 1, 'not again within 5 minutes');
  now('2026-10-09 10:05:40');
  await notifier.confirmStart(app);
  assert.equal(asks().length, 2, 'asked again after 5 minutes');

  await app.datastore().table('Bookings').updateRow({ ROWID: id, checked_in: true });
  now('2026-10-09 10:11:00');
  await notifier.confirmStart(app);
  assert.equal(asks().length, 2, 'no more once the host confirmed');
});

test('no answer 15 min after the start: the room is released and everyone is told', async (t) => {
  const { app, id } = await seed();
  t.mock.method(Date, 'now', () => atIST('2026-10-09 10:15:30'));
  sent.length = 0;
  await notifier.releaseUnconfirmed(app);
  assert.equal(app.tables.Bookings.find((b) => b.ROWID === id).status, 'RELEASED');
  assert.ok(sent.some((m) => m.extra.card && m.extra.card.title === 'Room released'));
});

test('details changed: everyone gets a card with each change as was and now', async () => {
  const { app, id } = await seed();
  sent.length = 0;
  await notifier.handle(app, { type: 'DETAILS_CHANGED', booking_id: id }, {
    by: 'Olivia',
    changes: [
      { field: 'title', label: 'Meeting name', from: 'Design sync', to: 'Design review' },
      { field: 'purpose', label: 'Purpose', from: 'Old goal', to: 'Review mockups' },
    ],
  });
  const people = sent.map((m) => m.to).sort();
  assert.deepEqual(people, ['a@example.com,b@example.com,org@example.com']);
  const m = sent[0];
  assert.equal(m.extra.card.title, 'Meeting details changed');
  const d = rows(m);
  assert.equal(d.Meeting, 'Design sync → Design review');
  assert.equal(m.extra.slides[0].data.filter((r) => 'Purpose' in r).length, 1, 'each row once');
  assert.equal(d.Purpose, 'Old goal → Review mockups');
  assert.equal(d['Changed by'], 'Olivia');
  assert.match(m.text, /Design sync → Design review/);
});

test('re-invited: only that person gets a fresh invitation with Accept / Decline', async () => {
  const { app, id } = await seed();
  sent.length = 0;
  await notifier.handle(app, { type: 'REINVITED', booking_id: id }, { email: 'b@example.com', name: 'Bina', by: 'Olivia' });
  assert.deepEqual(sent.map((m) => m.to), ['b@example.com']);
  const m = sent[0];
  assert.equal(m.extra.card.title, 'Meeting invitation');
  assert.match(m.text, /Olivia invited you again/);
  assert.deepEqual(reply(m).map((x) => x.label), ['Accept', 'Decline']);
});

test('buttons say which environment their booking is in, so RoomBot answers Development or Production', async (t) => {
  const { app, id } = await seed();
  const saved = process.env.CATALYST_ENVIRONMENT;
  process.env.CATALYST_ENVIRONMENT = 'Production';
  t.after(() => { if (saved === undefined) delete process.env.CATALYST_ENVIRONMENT; else process.env.CATALYST_ENVIRONMENT = saved; });
  sent.length = 0;
  await notifier.handle(app, { type: 'BOOKING_CONFIRMED', booking_id: id }, {});
  const invite = sent.find((m) => m.to.includes('a@example.com'));
  const [accept] = reply(invite);
  assert.deepEqual(accept.arguments, { booking: String(id), answer: 'ACCEPTED', env: 'Production' });
});

test('"Open My meetings" opens the meeting in the app at its clean address, even if APP_URL still names index.html', async (t) => {
  const { app, id } = await seed();
  const saved = process.env.APP_URL;
  t.after(() => { if (saved === undefined) delete process.env.APP_URL; else process.env.APP_URL = saved; });
  for (const url of ['https://rooms.example/app/', 'https://rooms.example/app/index.html']) {
    process.env.APP_URL = url;
    sent.length = 0;
    await notifier.handle(app, { type: 'BOOKING_CONFIRMED', booking_id: id }, {});
    const open = sent.find((m) => m.to.includes('a@example.com')).extra.buttons.find((x) => x.action.type === 'open.url');
    assert.equal(open.label, 'Open My meetings');
    assert.equal(open.action.data.web, `https://rooms.example/app/meetings?id=${id}`);
  }
});
