const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeApp } = require('../../booking_api/test/fakeCatalyst');
const cliq = require('../channels/cliq');

const sent = [];
cliq.sendDM = async (app, r, text) => { if (r.length) sent.push(text); };
const notifier = require('../index');

async function seedWithOutbox(n = 2) {
  const app = createFakeApp();
  const t = (name) => app.datastore().table(name);
  const room = await t('Rooms').insertRow({ name: 'Meeting Room', max_people: 10, is_active: true });
  const b = await t('Bookings').insertRow({
    room_id: room.ROWID, title: 'Standup', meeting_type: 'INTERNAL', purpose: 'Daily', organizer_email: 'org@example.com', organizer_name: 'Org',
    start_time: '2026-10-08 10:00:00', end_time: '2026-10-08 10:30:00', duration_minutes: 30, status: 'CONFIRMED',
  });
  await t('BookingParticipants').insertRow({ booking_id: b.ROWID, user_email: 'org@example.com', user_name: 'Org', role: 'ORGANIZER', status: 'CONFIRMED' });
  await t('BookingParticipants').insertRow({ booking_id: b.ROWID, user_email: 'a@example.com', user_name: 'A', role: 'CO_PARTNER', status: 'CONFIRMED' });
  for (let i = 0; i < n; i += 1) {
    await t('NotificationOutbox').insertRow({ type: 'MEETING_EXTENDED', booking_id: b.ROWID, payload: JSON.stringify({ by: 'Org' }), status: 'PENDING', attempts: 0 });
  }
  return app;
}

test('two notifier runs at the same moment send each queued message once', async () => {
  const single = await seedWithOutbox();
  sent.length = 0;
  await notifier.processOutbox(single);
  const once = sent.length;
  assert.ok(once > 0, 'something is sent');

  const app = await seedWithOutbox();
  sent.length = 0;
  await Promise.all([notifier.processOutbox(app), notifier.processOutbox(app), notifier.processOutbox(app)]);
  assert.equal(sent.length, once, 'no duplicate Cliq messages');
  assert.ok(app.tables.NotificationOutbox.every((r) => r.status === 'DONE'));
  assert.equal((app.tables.Settings || []).length, 0, 'lock released afterwards');
});

test('a lock left behind by a crashed run is taken over after it goes stale', async (t) => {
  const app = await seedWithOutbox(1);
  await app.datastore().table('Settings').insertRow({ setting_key: 'outbox_lock', value: String(Date.now() - 10 * 60000) });
  sent.length = 0;
  await notifier.processOutbox(app);
  assert.ok(sent.length > 0, 'stale lock did not block delivery');
  assert.equal(app.tables.NotificationOutbox[0].status, 'DONE');
  void t;
});

test('a fresh lock held by another run is respected', async () => {
  const app = await seedWithOutbox(1);
  await app.datastore().table('Settings').insertRow({ setting_key: 'outbox_lock', value: String(Date.now()) });
  sent.length = 0;
  await notifier.processOutbox(app);
  assert.equal(sent.length, 0, 'the other run is sending; this one stays out of the way');
  assert.equal(app.tables.NotificationOutbox[0].status, 'PENDING');
});
