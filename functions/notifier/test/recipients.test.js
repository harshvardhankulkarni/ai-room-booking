const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeApp } = require('../../booking_api/test/fakeCatalyst');
const cliq = require('../channels/cliq');
const mail = require('../channels/mail');

const sent = [];
cliq.sendDM = async (app, recips, text) => { if (recips.length) sent.push({ ch: 'cliq', to: recips.map((r) => r.email).sort(), text }); };
mail.send = async (app, to, subject) => { if (to.length) sent.push({ ch: 'mail', to: [...to].sort(), subject }); };
const { handle } = require('../index');

async function seed() {
  const app = createFakeApp();
  const t = (n) => app.datastore().table(n);
  const room = await t('Rooms').insertRow({ name: 'Sales Cabin', max_people: 10, is_active: true });
  const b = await t('Bookings').insertRow({
    room_id: room.ROWID, title: 'Pricing', meeting_type: 'CLIENT', client_name: 'Northwind', purpose: 'Contract',
    organizer_email: 'org@example.com', organizer_name: 'Org', start_time: '2026-10-08 10:00:00', end_time: '2026-10-08 11:00:00', status: 'CONFIRMED',
  });
  for (const [e, role] of [['org@example.com', 'ORGANIZER'], ['a@example.com', 'CO_PARTNER'], ['b@example.com', 'CO_PARTNER']]) {
    await t('BookingParticipants').insertRow({ booking_id: b.ROWID, user_email: e, user_name: e, role, status: 'CONFIRMED' });
  }
  return { app, id: b.ROWID };
}
const run = async (type, payload = {}) => {
  sent.length = 0;
  const { app, id } = await seed();
  await handle(app, { type, booking_id: id }, payload);
  return sent;
};
const ALL = ['a@example.com', 'b@example.com', 'org@example.com'];

test('booking confirmed: organizer and every participant get Cliq + email', async () => {
  const s = await run('BOOKING_CONFIRMED');
  const reached = (ch) => [...new Set(s.filter((m) => m.ch === ch).flatMap((m) => m.to))].sort();
  assert.deepEqual(reached('cliq'), ALL);
  assert.deepEqual(reached('mail'), ALL);
});

for (const type of ['BOOKING_CANCELLED', 'MEETING_EXTENDED', 'MEETING_ENDED']) {
  test(`${type}: everyone gets Cliq + email`, async () => {
    const s = await run(type, { freed_from: '10:30' });
    assert.deepEqual(s.map((m) => m.ch), ['cliq', 'mail']);
    assert.ok(s.every((m) => JSON.stringify(m.to) === JSON.stringify(ALL)));
  });
}

test('participants changed: added, removed and the rest are all told', async () => {
  const s = await run('PARTICIPANTS_CHANGED', { added: ['b@example.com'], removed: ['x@example.com'] });
  const to = (ch) => s.filter((m) => m.ch === ch).map((m) => m.to.join(','));
  assert.deepEqual(to('cliq'), ['b@example.com', 'x@example.com', 'a@example.com,org@example.com']);
  assert.deepEqual(to('mail'), to('cliq'));
});
