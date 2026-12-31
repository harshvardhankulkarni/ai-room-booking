const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeApp } = require('../../booking_api/test/fakeCatalyst');
const { handleLeavers, housekeeping } = require('../cleanup');

const future = (h) => `2099-01-05 ${h}:00:00`;

test('leaver: own upcoming meetings cancelled + slots freed; removed from others; everyone notified', async () => {
  const app = createFakeApp();
  const t = (n) => app.datastore().table(n);
  const own = await t('Bookings').insertRow({ organizer_email: 'gone@example.com', status: 'CONFIRMED', start_time: future(10), end_time: future(11), headcount: 2 });
  await t('BookingSlots').insertRow({ booking_id: own.ROWID, slot_key: '1_20990105_1000' });
  await t('BookingParticipants').insertRow({ booking_id: own.ROWID, user_email: 'gone@example.com', role: 'ORGANIZER', status: 'CONFIRMED', start_time: future(10) });
  await t('BookingParticipants').insertRow({ booking_id: own.ROWID, user_email: 'a@example.com', role: 'CO_PARTNER', status: 'CONFIRMED', start_time: future(10) });
  const other = await t('Bookings').insertRow({ organizer_email: 'a@example.com', status: 'CONFIRMED', start_time: future(14), end_time: future(15), headcount: 2 });
  await t('BookingParticipants').insertRow({ booking_id: other.ROWID, user_email: 'gone@example.com', role: 'CO_PARTNER', status: 'CONFIRMED', start_time: future(14) });

  assert.deepEqual(await handleLeavers(app, ['gone@example.com']), { cancelled: 1, removed: 1 });
  const row = (id) => app.tables.Bookings.find((b) => b.ROWID === id);
  assert.deepEqual([row(own.ROWID).status, row(own.ROWID).cancel_reason], ['CANCELLED', 'ORGANIZER_LEFT']);
  assert.equal(app.tables.BookingSlots.length, 0);
  assert.equal(row(other.ROWID).headcount, 1);
  const msgs = app.tables.NotificationOutbox.map((n) => [n.type, JSON.parse(n.payload)]);
  assert.deepEqual(msgs[0][1].recipients, ['a@example.com']);
  assert.deepEqual(msgs[1], ['PARTICIPANTS_CHANGED', { added: [], removed: ['gone@example.com'] }]);
  assert.equal(app.tables.AuditLog.length, 2);
});

test('housekeeping removes slot locks of meetings that ended days ago only', async () => {
  const app = createFakeApp();
  const t = (n) => app.datastore().table(n);
  const ist = (d) => new Date(Date.now() + 330 * 60000 + d * 86400000).toISOString().slice(0, 19).replace('T', ' ');
  const old = await t('Bookings').insertRow({ status: 'CONFIRMED', end_time: ist(-3) });
  const recent = await t('Bookings').insertRow({ status: 'CONFIRMED', end_time: ist(-1) });
  await t('BookingSlots').insertRow({ booking_id: old.ROWID, slot_key: 'old' });
  await t('BookingSlots').insertRow({ booking_id: recent.ROWID, slot_key: 'recent' });
  await housekeeping(app);
  assert.deepEqual(app.tables.BookingSlots.map((s) => s.slot_key), ['recent']);
});

test('leaver removed from a meeting: their person locks for it are released', async () => {
  const crypto = require('crypto');
  const app = createFakeApp();
  const t = (n) => app.datastore().table(n);
  const b = await t('Bookings').insertRow({ organizer_email: 'a@example.com', status: 'CONFIRMED', start_time: future(14), end_time: future(15), headcount: 2 });
  await t('BookingParticipants').insertRow({ booking_id: b.ROWID, user_email: 'gone@example.com', role: 'CO_PARTNER', status: 'CONFIRMED', start_time: future(14) });
  const key = (email, hhmm) => `p${crypto.createHash('sha1').update(email).digest('hex').slice(0, 16)}_20990105_${hhmm}`;
  await t('BookingSlots').insertRow({ booking_id: b.ROWID, room_id: 0, slot_key: key('gone@example.com', '1400') });
  await t('BookingSlots').insertRow({ booking_id: b.ROWID, room_id: 0, slot_key: key('a@example.com', '1400') });
  await t('BookingSlots').insertRow({ booking_id: b.ROWID, room_id: 7, slot_key: '7_20990105_1400' });

  await handleLeavers(app, ['gone@example.com']);
  assert.deepEqual(app.tables.BookingSlots.map((x) => x.slot_key).sort(), [key('a@example.com', '1400'), '7_20990105_1400'].sort());
});

test('leaver cancels own meeting: people who declined keep DECLINED and get no message', async () => {
  const app = createFakeApp();
  const t = (n) => app.datastore().table(n);
  const own = await t('Bookings').insertRow({ organizer_email: 'gone@example.com', status: 'CONFIRMED', start_time: future(10), end_time: future(11), headcount: 2 });
  await t('BookingParticipants').insertRow({ booking_id: own.ROWID, user_email: 'gone@example.com', role: 'ORGANIZER', status: 'CONFIRMED', start_time: future(10) });
  await t('BookingParticipants').insertRow({ booking_id: own.ROWID, user_email: 'no@example.com', role: 'CO_PARTNER', status: 'DECLINED', start_time: future(10) });
  await handleLeavers(app, ['gone@example.com']);
  assert.equal(app.tables.BookingParticipants.find((p) => p.user_email === 'no@example.com').status, 'DECLINED');
  assert.ok(!JSON.parse(app.tables.NotificationOutbox[0].payload).recipients.includes('no@example.com'));
});
