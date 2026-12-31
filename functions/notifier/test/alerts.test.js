const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeApp } = require('../../booking_api/test/fakeCatalyst');
const cliq = require('../channels/cliq');
const calendar = require('../channels/calendar');

// People messages and admin alerts both go through cliq.sendDM; alerts start with ⚠️.
let peopleFail = false;
const alerts = [];
cliq.sendDM = async (app, r, text) => {
  if (text.startsWith('⚠️')) { alerts.push({ to: r.map((x) => x.email).sort().join(','), text }); return; }
  if (peopleFail) throw new Error('Cliq is down');
};
const notifier = require('../index');

async function seed({ type = 'MEETING_EXTENDED', attempts = 0, admins = [] } = {}) {
  const app = createFakeApp();
  app.userManagement = () => ({
    getAllUsers: async () => [
      ...admins.map((email) => ({ email_id: email, role_details: { role_name: 'App Administrator' } })),
      { email_id: 'someone@example.com', role_details: { role_name: 'App User' } },
    ],
  });
  const t = (name) => app.datastore().table(name);
  const room = await t('Rooms').insertRow({ name: 'Meeting Room', max_people: 10, is_active: true });
  const b = await t('Bookings').insertRow({
    room_id: room.ROWID, title: 'Standup', meeting_type: 'INTERNAL', purpose: 'Daily', organizer_email: 'org@example.com', organizer_name: 'Org',
    start_time: '2026-10-08 10:00:00', end_time: '2026-10-08 10:30:00', duration_minutes: 30, status: 'CONFIRMED',
  });
  await t('BookingParticipants').insertRow({ booking_id: b.ROWID, user_email: 'org@example.com', user_name: 'Org', role: 'ORGANIZER', status: 'CONFIRMED' });
  await t('NotificationOutbox').insertRow({ type, booking_id: b.ROWID, payload: JSON.stringify({ by: 'Org' }), status: 'PENDING', attempts });
  return app;
}

test.beforeEach((t) => {
  alerts.length = 0;
  peopleFail = false;
  process.env.ALERT_EMAILS = 'asha.rao@example.com';
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'warn', () => {});
});

test('a Zoho Calendar failure sends admins one Cliq alert naming the meeting and the error', async (t) => {
  t.mock.method(calendar, 'enabled', () => true);
  t.mock.method(calendar, 'createEvent', async () => { throw new Error('Calendar → 401: invalid token'); });
  const app = await seed({ type: 'BOOKING_CONFIRMED' });
  await notifier.processOutbox(app);
  assert.equal(app.tables.NotificationOutbox[0].status, 'DONE', 'people messages still went out');
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].to, 'asha.rao@example.com');
  assert.match(alerts[0].text, /Standup/);
  assert.match(alerts[0].text, /Meeting Room/);
  assert.match(alerts[0].text, /calendar/i);
  assert.match(alerts[0].text, /invalid token/);
});

test('a message that fails but will be retried does not alert anyone', async () => {
  peopleFail = true;
  const app = await seed({ attempts: 0 });
  await notifier.processOutbox(app);
  assert.equal(app.tables.NotificationOutbox[0].status, 'PENDING');
  assert.equal(alerts.length, 0);
});

test('a message that gives up after its last try alerts admins', async () => {
  peopleFail = true;
  const app = await seed({ attempts: 4 });
  await notifier.processOutbox(app);
  assert.equal(app.tables.NotificationOutbox[0].status, 'FAILED');
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].text, /gave up after 5 tries/);
  assert.match(alerts[0].text, /Cliq is down/);
});

test('everything delivered: no alert', async () => {
  const app = await seed();
  await notifier.processOutbox(app);
  assert.equal(alerts.length, 0);
});

test('without ALERT_EMAILS the alert goes to the app administrators', async () => {
  delete process.env.ALERT_EMAILS;
  peopleFail = true;
  const app = await seed({ attempts: 4, admins: ['asha.rao@example.com', 'maya.iyer@example.com'] });
  await notifier.processOutbox(app);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].to, 'asha.rao@example.com,maya.iyer@example.com');
});

test('a failing alert never breaks delivery', async (t) => {
  peopleFail = true;
  const app = await seed({ attempts: 4 });
  t.mock.method(cliq, 'sendDM', async () => { throw new Error('Cliq is down'); });
  await notifier.processOutbox(app);
  assert.equal(app.tables.NotificationOutbox[0].status, 'FAILED');
  assert.equal((app.tables.Settings || []).length, 0, 'lock released');
});

test('a failed nightly backup alerts admins', async (t) => {
  const backup = require('../backup');
  t.mock.method(backup, 'run', async () => { throw new Error('Stratus refused (try 1 of 3)'); });
  const app = await seed();
  await notifier.runAll(app);
  const msg = alerts.find((a) => /backup/i.test(a.text));
  assert.ok(msg, 'alert sent');
  assert.match(msg.text, /Nightly backup failed: Stratus refused \(try 1 of 3\)/);
});

test('the nightly backup runs from the every-minute job', async (t) => {
  const backup = require('../backup');
  const run = t.mock.method(backup, 'run', async () => false);
  await notifier.runAll(await seed());
  assert.equal(run.mock.callCount(), 1);
});
