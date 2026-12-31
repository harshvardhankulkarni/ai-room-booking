const test = require('node:test');
const assert = require('node:assert/strict');
const v = require('../lib/validate');
const { toCsv } = require('../services/reportService');

const now = { date: '2026-10-07', minutes: 10 * 60 + 7, stamp: '2026-10-07 10:07:00' };
const ok = (o) => v.validateBookingTime({ date: '2026-10-08', start: '10:00', duration_minutes: 60, ...o }, now);
const bad = (o, re) => assert.throws(() => ok(o), re);

test('duration must be 15–120 in 15-min steps', () => {
  assert.deepEqual(ok({ duration_minutes: 15 }), { startMin: 600, endMin: 615 });
  assert.deepEqual(ok({ duration_minutes: 120 }), { startMin: 600, endMin: 720 });
  bad({ duration_minutes: 0 }, /Duration/);
  bad({ duration_minutes: 135 }, /Duration/);
  bad({ duration_minutes: 20 }, /Duration/);
  bad({ start: '10:10' }, /boundary/);
});

test('office hours and past times', () => {
  bad({ start: '07:45' }, /office hours/);
  bad({ start: '19:30', duration_minutes: 60 }, /office hours/);
  bad({ date: '2026-10-06' }, /past/);
  bad({ date: '2026-10-07', start: '09:45' }, /past/);
  assert.ok(ok({ date: '2026-10-07', start: '10:00' })); // current slot still bookable
  bad({ date: '2027-03-01' }, /days ahead/);
});

test('participants: 1 to 10 people, org users only, de-duplicated', () => {
  const me = 'me@example.com';
  assert.deepEqual(v.normalizeParticipants([], me), []);
  assert.deepEqual(v.normalizeParticipants(['A@example.com', 'a@example.com', me], me), ['a@example.com']);
  const nine = Array.from({ length: 9 }, (_, i) => `u${i}@example.com`);
  assert.equal(v.normalizeParticipants(nine, me).length, 9);
  assert.throws(() => v.normalizeParticipants([...nine, 'x@example.com'], me), /at most 10/);
  assert.throws(() => v.normalizeParticipants(['a@example.com', 'c@example.com'], me, 2), /at most 2/);
  assert.throws(() => v.normalizeParticipants(['someone@gmail.com'], me), /Not an organization user/);
});

test('csv export', () => {
  const csv = toCsv({
    rooms: [{ id: '1', name: 'Meeting Room' }, { id: '2', name: 'Sales Cabin' }],
    users: [{
      name: 'Ravi, K', email: 'r@example.com', department: 'Sales', meetings: 2,
      total_minutes: 90, organizer_minutes: 60, copartner_minutes: 30, internal_minutes: 30, client_minutes: 60, rooms: { 2: 90 },
    }],
  });
  assert.equal(csv.split('\n')[1], '"Ravi, K",r@example.com,Sales,2,1.50,1.00,0.50,0.50,1.00,0.00,1.50');
});

test('online meeting: none / existing link / new Zoho Meeting with co-hosts and guests', () => {
  const me = 'me@example.com';
  const people = ['a@example.com', 'b@example.com'];
  assert.equal(v.validateOnline({}, me, people).online_mode, 'NONE');
  assert.equal(v.validateOnline({ is_hybrid: true }, me, people).online_mode, 'ZOHO'); // older clients
  const ex = v.validateOnline({ online_mode: 'EXISTING', meeting_link: ' https://meet.google.com/abc-defg-hij ' }, me, people);
  assert.deepEqual([ex.meeting_link, ex.is_hybrid], ['https://meet.google.com/abc-defg-hij', false]);
  assert.throws(() => v.validateOnline({ online_mode: 'EXISTING', meeting_link: 'meet.zoho.in/x' }, me, people), /https:\/\//);
  const z = v.validateOnline({
    online_mode: 'ZOHO', cohosts: ['A@example.com', me], guests: ['ceo@northwind.example', 'b@example.com', 'CEO@northwind.example'],
  }, me, people);
  assert.deepEqual([z.is_hybrid, JSON.parse(z.meeting_cohosts), JSON.parse(z.meeting_guests)], [true, ['a@example.com'], ['ceo@northwind.example']]);
  assert.throws(() => v.validateOnline({ online_mode: 'ZOHO', cohosts: ['x@example.com'] }, me, people), /Co-hosts must be people in this meeting/);
  assert.throws(() => v.validateOnline({ online_mode: 'ZOHO', guests: ['not-an-email'] }, me, people), /valid email/);
  assert.throws(() => v.validateOnline({ online_mode: 'TEAMS' }, me, people), /NONE, EXISTING or ZOHO/);
});

test('CSV export: a name that looks like a formula is written as text', () => {
  const csv = toCsv({
    rooms: [],
    users: [{
      name: '=HYPERLINK("x")', email: 'r@example.com', department: '+Sales', meetings: 1,
      total_minutes: 60, organizer_minutes: 60, copartner_minutes: 0, internal_minutes: 60, client_minutes: 0, rooms: {},
    }],
  });
  assert.ok(csv.split('\n')[1].startsWith(`"'=HYPERLINK(""x"")",r@example.com,'+Sales,`));
});
