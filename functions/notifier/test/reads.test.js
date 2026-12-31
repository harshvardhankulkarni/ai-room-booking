// Catalyst's free tier limits Data Store reads, so an idle notifier run must stay cheap.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeApp } = require('../../booking_api/test/fakeCatalyst');
const cliq = require('../channels/cliq');

const sent = [];
cliq.sendDM = async (app, r, text, extra) => { if (r.length) sent.push({ to: r.map((x) => x.email).join(','), title: extra && extra.card && extra.card.title }); };
process.env.AUTO_RELEASE_MINUTES = '15';
const notifier = require('../index');

const atIST = (stamp) => Date.parse(`${stamp.replace(' ', 'T')}Z`) - 330 * 60000;
function counting(app) {
  const zcql = app.zcql();
  let reads = 0;
  app.zcql = () => ({ executeZCQLQuery: async (sql) => { reads += 1; return zcql.executeZCQLQuery(sql); } });
  return () => reads;
}

test('an idle run makes at most 2 reads', async (t) => {
  t.mock.method(Date, 'now', () => atIST('2026-10-09 10:07:00')); // outside the 15-minute clean-up window
  const app = createFakeApp();
  const reads = counting(app);
  await notifier.runAll(app);
  assert.ok(reads() <= 2, `${reads()} reads`);
});

test('one combined read still drives reminders, start confirmation, end prompt and release (booleans may come back as text)', async (t) => {
  const app = createFakeApp();
  const tb = (n) => app.datastore().table(n);
  const room = await tb('Rooms').insertRow({ name: 'Meeting Room', max_people: 10, is_active: true });
  const add = async (title, start, end, extra = {}) => {
    const b = await tb('Bookings').insertRow({
      room_id: room.ROWID, title, meeting_type: 'INTERNAL', purpose: 'x', organizer_email: `${title}@example.com`, organizer_name: title,
      start_time: start, end_time: end, duration_minutes: 30, status: 'CONFIRMED', reminder_sent: 'false', checked_in: 'false', ...extra,
    });
    await tb('BookingParticipants').insertRow({ booking_id: b.ROWID, user_email: `${title}@example.com`, user_name: title, role: 'ORGANIZER', response: 'ACCEPTED', status: 'CONFIRMED' });
    return b;
  };
  await add('soon', '2026-10-09 10:10:00', '2026-10-09 10:40:00');
  await add('started', '2026-10-09 09:58:00', '2026-10-09 10:58:00');
  await add('ending', '2026-10-09 09:30:00', '2026-10-09 10:05:00', { checked_in: 'true' });
  const late = await add('late', '2026-10-09 09:45:00', '2026-10-09 10:30:00');
  t.mock.method(Date, 'now', () => atIST('2026-10-09 10:02:00'));
  sent.length = 0;
  await notifier.runAll(app);
  const got = (who) => sent.filter((m) => m.to === `${who}@example.com`).map((m) => m.title);
  assert.deepEqual(got('soon'), ['Your meeting starts soon']);
  assert.deepEqual(got('started'), ['Is your meeting running?']);
  assert.deepEqual(got('ending'), ['Is your meeting still going?']);
  assert.deepEqual(got('late'), ['Room released']);
  assert.equal(app.tables.Bookings.find((b) => b.ROWID === late.ROWID).status, 'RELEASED');
});
