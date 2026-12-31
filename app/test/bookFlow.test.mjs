import test from 'node:test';
import assert from 'node:assert/strict';
import {
  lengthChoices, freeStartsFor, suggestedTitle, upcomingOnly, roomsFor,
} from '../src/bookFlow.js';

const day = (extra = {}) => ({
  date: '2026-10-14',
  now: { date: '2026-10-13', minutes: 600 },
  office_start: '09:00',
  office_end: '12:00',
  slot_minutes: 15,
  min_duration: 15,
  max_duration: 120,
  closed: '',
  rooms: [{ id: 1, name: 'Meeting Room', max_people: 5, is_active: true }, { id: 2, name: 'Sales Cabin', max_people: 10, is_active: true }],
  bookings: [{ room_id: 1, start: '10:00', end: '10:30' }],
  ...extra,
});

test('length choices: 15, 30, 45 min, 1 h, 1½ h, 2 h within the limits', () => {
  assert.deepEqual(lengthChoices(15, 120), [15, 30, 45, 60, 90, 120]);
  assert.deepEqual(lengthChoices(30, 60), [30, 45, 60]);
});

test('free start times for a room: the whole meeting must fit before the next booking and closing time', () => {
  assert.deepEqual(freeStartsFor(day(), 1, 60), ['09:00', '10:30', '10:45', '11:00']);
  assert.deepEqual(freeStartsFor(day(), 2, 120).slice(-1), ['10:00']);
});

test('today: no start before the current slot', () => {
  const today = day({ date: '2026-10-13', now: { date: '2026-10-13', minutes: 10 * 60 + 40 } });
  assert.deepEqual(freeStartsFor(today, 2, 60), ['10:30', '10:45', '11:00']);
});

test('closed day: nothing', () => {
  assert.deepEqual(freeStartsFor(day({ closed: 'Diwali' }), 2, 30), []);
});

test('suggested title from the people invited (by first name)', () => {
  const users = [{ email: 'a@x.in', name: 'Sara Khan' }, { email: 'b@x.in', name: 'Amit Joshi' }, { email: 'c@x.in', name: 'Ravi Kumar' }];
  assert.equal(suggestedTitle([], users), '');
  assert.equal(suggestedTitle(['a@x.in'], users), 'Meeting with Sara');
  assert.equal(suggestedTitle(['a@x.in', 'b@x.in'], users), 'Meeting with Sara and Amit');
  assert.equal(suggestedTitle(['a@x.in', 'b@x.in', 'c@x.in'], users), 'Meeting with Sara, Amit and Ravi');
  assert.equal(suggestedTitle(['a@x.in', 'b@x.in', 'c@x.in', 'zz@x.in'], users), 'Meeting with Sara, Amit and 2 more');
});

test('suggestions already over are dropped; ones running now (current slot) stay', () => {
  const now = { date: '2026-10-13', minutes: 17 * 60 + 20 };
  const list = [
    { date: '2026-10-13', start: '16:15', end: '16:45' },
    { date: '2026-10-13', start: '17:15', end: '17:45' },
    { date: '2026-10-13', start: '17:30', end: '18:00' },
    { date: '2026-10-14', start: '09:00', end: '09:30' },
  ];
  assert.deepEqual(upcomingOnly(list, now).map((s) => s.start), ['17:15', '17:30', '09:00']);
});

test('rooms that fit the group (you + people invited), active only', () => {
  const rooms = [...day().rooms, { id: 3, name: 'Old', max_people: 20, is_active: false }];
  assert.deepEqual(roomsFor(rooms, 4).map((r) => r.id), [1, 2]);
  assert.deepEqual(roomsFor(rooms, 5).map((r) => r.id), [1, 2], 'a 5-person room fits 5');
  assert.deepEqual(roomsFor(rooms, 6).map((r) => r.id), [2]);
});

import { PURPOSE_CHOICES, titleFor } from '../src/bookFlow.js';

test('purpose quick-picks exist and end with Other', () => {
  assert.ok(PURPOSE_CHOICES.length >= 5);
  assert.equal(PURPOSE_CHOICES[PURPOSE_CHOICES.length - 1], 'Other');
});

test('titleFor: what I typed wins, else the people suggestion, else a quick-picked purpose', () => {
  assert.equal(titleFor({ touched: true, typed: 'My title', suggested: 'Meeting with Ravi', chip: 'Review' }), 'My title');
  assert.equal(titleFor({ touched: false, typed: '', suggested: 'Meeting with Ravi', chip: 'Review' }), 'Meeting with Ravi');
  assert.equal(titleFor({ touched: false, typed: '', suggested: '', chip: 'Review' }), 'Review');
  assert.equal(titleFor({ touched: false, typed: '', suggested: '', chip: 'Other' }), '');
  assert.equal(titleFor({ touched: false, typed: '', suggested: '', chip: '' }), '');
});

import { whyLater } from '../src/bookFlow.js';

test('whyLater: explains when a room is free earlier than the first time that suits everyone', () => {
  const data = {
    date: '2026-10-14', closed: false, slot_minutes: 15, office_start: '09:00', office_end: '12:00', now: { date: '2026-10-14', minutes: 9 * 60 },
    bookings: [],
  };
  const rooms = [{ id: 1 }];
  assert.equal(whyLater([{ start: '10:00', end: '11:00' }], data, rooms, 60), "A room is free from 09:00, but you or someone invited is busy until 10:00.");
  assert.equal(whyLater([{ start: '09:00', end: '10:00' }], data, rooms, 60), '', 'the first time is the earliest: nothing to explain');
  assert.equal(whyLater([], data, rooms, 60), '');
  assert.equal(whyLater(null, data, rooms, 60), '');
});
