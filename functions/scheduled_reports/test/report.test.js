const test = require('node:test');
const assert = require('node:assert/strict');
const { buildReport, toCsv, toHtml } = require('../report');

const b = (id, room, status, start, end, mins, type = 'INTERNAL', client = '', org = 'a@example.com') => ({
  ROWID: id, room_id: room, status, start_time: `2026-10-05 ${start}:00`, end_time: `2026-10-05 ${end}:00`, duration_minutes: mins, meeting_type: type, client_name: client, organizer_email: org,
});

test('weekly report: totals, rooms, top users, clients, no-shows, busiest hour', () => {
  const bookings = [
    b('1', 'r1', 'CONFIRMED', '10:00', '11:00', 60, 'CLIENT', 'Northwind'),
    b('2', 'r1', 'CONFIRMED', '10:00', '10:30', 30),
    b('3', 'r2', 'CONFIRMED', '14:00', '15:30', 90, 'CLIENT', ' northwind '),
    b('4', 'r2', 'RELEASED', '16:00', '17:00', 60, 'INTERNAL', '', 'b@example.com'),
    b('5', 'r2', 'CANCELLED', '09:00', '10:00', 60),
  ];
  const participants = [
    { user_email: 'a@example.com', duration_minutes: 60, meeting_type: 'CLIENT' },
    { user_email: 'a@example.com', duration_minutes: 30, meeting_type: 'INTERNAL' },
    { user_email: 'c@example.com', duration_minutes: 90, meeting_type: 'CLIENT' },
  ];
  const r = buildReport({
    from: '2026-10-05', to: '2026-10-11', bookings, participants,
    rooms: [{ ROWID: 'r1', name: 'Meeting Room' }, { ROWID: 'r2', name: 'Sales Cabin' }],
    users: new Map([['a@example.com', { name: 'Ravi', department: 'Sales' }]]),
    capacityMinutes: 5 * 720,
  });
  assert.deepEqual(r.totals, { meetings: 3, roomHours: 3, clientHours: 2.5, internalHours: 0.5, cancelled: 1, noShows: 1, busiestHour: '10:00–11:00' });
  assert.deepEqual(r.rooms.map((x) => [x.name, x.meetings, x.hours, x.utilization]), [['Meeting Room', 2, 1.5, 2.5], ['Sales Cabin', 1, 1.5, 2.5]]);
  assert.deepEqual(r.topUsers.map((u) => [u.name, u.hours]), [['Ravi', 1.5], ['c@example.com', 1.5], ['b@example.com', 0]]);
  assert.deepEqual(r.clients.map((c) => [c.client, c.meetings, c.hours]), [['Northwind', 2, 2.5]]);
  assert.deepEqual(r.noShows.map((n) => [n.email, n.count]), [['b@example.com', 1]]);
  assert.match(toCsv(r).split('\n')[1], /^Ravi,a@example.com,Sales,2,1.5,1,0.5,0$/);
  assert.match(toHtml(r, 'Weekly room usage', ''), /Weekly room usage.*Sales Cabin/s);
});

test('report emails count only people who accepted (or legacy rows without an answer)', () => {
  const r = buildReport({
    from: '2026-10-05', to: '2026-10-11', rooms: [], users: new Map(), capacityMinutes: 0,
    bookings: [b('1', 'r1', 'CONFIRMED', '10:00', '11:00', 60)],
    participants: [
      { user_email: 'host@example.com', duration_minutes: 60, response: 'ACCEPTED' },
      { user_email: 'quiet@example.com', duration_minutes: 60, response: 'INVITED' },
      { user_email: 'old@example.com', duration_minutes: 60 },
    ],
  });
  assert.deepEqual(r.people.map((p) => p.email).sort(), ['host@example.com', 'old@example.com']);
});

test('CSV attachment: a name that looks like a formula is written as text', () => {
  const csv = toCsv({ people: [{ name: '@SUM(A1)', email: 'a@example.com', department: '-x', meetings: 1, minutes: 60, client: 0, internal: 60, noShows: 0 }] });
  assert.match(csv.split('\n')[1], /^'@SUM\(A1\),a@example\.com,'-x,/);
});
