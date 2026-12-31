import test from 'node:test';
import assert from 'node:assert/strict';
import { findRooms } from '../src/slots.js';

// A future day, 09:00–20:00, 15-min slots. Meeting Room (10 people) is busy 10:00–11:00; Sales Cabin holds 4.
const day = (bookings = []) => ({
  date: '2030-01-07',
  now: { date: '2030-01-01', minutes: 600 },
  office_start: '09:00',
  office_end: '20:00',
  slot_minutes: 15,
  min_duration: 15,
  max_duration: 120,
  closed: '',
  rooms: [{ id: 1, name: 'Meeting Room', max_people: 10 }, { id: 2, name: 'Sales Cabin', max_people: 4 }],
  bookings,
});
const busy = { room_id: 1, start: '10:00', end: '11:00' };

test('rooms free for the whole meeting are offered at the asked time', () => {
  const r = findRooms(day([busy]), { start: 9 * 60, duration: 60, people: 2 });
  assert.deepEqual(r.map((x) => [x.room.name, x.start, x.exact]), [['Meeting Room', 540, true], ['Sales Cabin', 540, true]]);
});

test('a room that becomes busy part-way offers its next time that fits instead', () => {
  const r = findRooms(day([busy]), { start: 9 * 60 + 30, duration: 60, people: 2 });
  assert.deepEqual(r.map((x) => [x.room.name, x.start, x.exact]), [['Sales Cabin', 570, true], ['Meeting Room', 660, false]]);
});

test('rooms too small for the group are left out', () => {
  const r = findRooms(day(), { start: 9 * 60, duration: 30, people: 6 });
  assert.deepEqual(r.map((x) => x.room.name), ['Meeting Room']);
});

test('a meeting that would run past closing time is not offered', () => {
  const r = findRooms(day(), { start: 19 * 60 + 30, duration: 60, people: 1 });
  assert.equal(r.filter((x) => x.exact).length, 0);
});

test('a closed day offers nothing', () => {
  assert.deepEqual(findRooms({ ...day(), closed: 'Holiday' }, { start: 600, duration: 30, people: 1 }), []);
});
