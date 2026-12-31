import test from 'node:test';
import assert from 'node:assert/strict';
import { ribbon } from '../src/ribbon.js';

const me = { email: 'asha@example.com' };
const day = (extra = {}) => ({
  date: '2026-10-14',
  now: { date: '2026-10-14', minutes: 14 * 60 },
  office_start: '09:00',
  office_end: '19:00',
  closed: '',
  bookings: [
    { id: 'a', room_id: 1, title: 'Stand-up', start: '10:00', end: '11:00', organizer_email: 'x@example.com', participants: [] },
    { id: 'b', room_id: 1, title: 'Mine', start: '16:00', end: '16:30', organizer_email: 'y@example.com', participants: [{ email: 'asha@example.com' }] },
    { id: 'c', room_id: 2, title: 'Other room', start: '12:00', end: '13:00', organizer_email: 'x@example.com', participants: [] },
  ],
  ...extra,
});

test('blocks are placed as a share of office hours; mine vs someone else; past ones marked', () => {
  const r = ribbon(day(), 1, me);
  assert.deepEqual(r.blocks.map((b) => [b.id, b.left, b.width, b.mine, b.past]), [
    ['a', 10, 10, false, true],
    ['b', 70, 5, true, false],
  ]);
  assert.equal(r.past, 50, 'hatched up to now (14:00 is half way through 09:00–19:00)');
  assert.equal(r.now, 50);
});

test('hour labels every two hours from the start, last one at closing time', () => {
  assert.deepEqual(ribbon(day(), 1, me).ticks.map((t) => [t.label, t.at]), [
    ['09:00', 0], ['11:00', 20], ['13:00', 40], ['15:00', 60], ['17:00', 80], ['19:00', 100],
  ]);
});

test('another day: no now-marker; earlier days fully past, later days not at all', () => {
  const later = ribbon(day({ date: '2026-10-15' }), 1, me);
  assert.deepEqual([later.now, later.past], [null, 0]);
  const earlier = ribbon(day({ date: '2026-10-13' }), 1, me);
  assert.deepEqual([earlier.now, earlier.past], [null, 100]);
});

test('before opening / after closing the marker stays at the edge; closed days are fully hatched', () => {
  assert.deepEqual([ribbon(day({ now: { date: '2026-10-14', minutes: 8 * 60 } }), 1, me).now, ribbon(day({ now: { date: '2026-10-14', minutes: 8 * 60 } }), 1, me).past], [0, 0]);
  assert.equal(ribbon(day({ now: { date: '2026-10-14', minutes: 21 * 60 } }), 1, me).now, 100);
  assert.equal(ribbon(day({ closed: 'Diwali' }), 1, me).past, 100);
});

test('no hour label crowding the closing time (09:00–20:00 shows ... 17:00, 20:00)', () => {
  assert.deepEqual(ribbon(day({ office_end: '20:00' }), 1, me).ticks.map((t) => t.label), ['09:00', '11:00', '13:00', '15:00', '17:00', '20:00']);
});

import { startAtFraction } from '../src/ribbon.js';

test('startAtFraction: a click on the free strip becomes a bookable start (snapped down to the slot), or null', () => {
  const data = {
    date: '2026-10-14', closed: '', office_start: '09:00', office_end: '20:00', slot_minutes: 15, min_duration: 15,
    now: { date: '2026-10-13', minutes: 600 }, bookings: [{ room_id: 1, start: '10:00', end: '11:00' }],
  };
  const at = (hhmm) => (Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)) - 540) / 660;
  assert.equal(startAtFraction(data, 1, at('09:00')), '09:00');
  assert.equal(startAtFraction(data, 1, at('14:12')), '14:00');
  assert.equal(startAtFraction(data, 1, at('19:59')), '19:45');
  assert.equal(startAtFraction(data, 1, at('10:30')), null, 'inside a booking');
  assert.equal(startAtFraction(data, 2, at('10:30')), '10:30', 'another room is free then');
  const today = { ...data, date: '2026-10-14', now: { date: '2026-10-14', minutes: 12 * 60 + 5 } };
  assert.equal(startAtFraction(today, 1, at('11:30')), null, 'already past');
  assert.equal(startAtFraction(today, 1, at('12:07')), '12:00', 'the current slot: its start is past but it can still be booked from now');
  assert.equal(startAtFraction({ ...data, closed: 'Weekend' }, 1, 0.5), null);
});
