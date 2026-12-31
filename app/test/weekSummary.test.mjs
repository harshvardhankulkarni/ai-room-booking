import test from 'node:test';
import assert from 'node:assert/strict';
import { freeMinutes, freeText } from '../src/weekSummary.js';

const day = { office_start: '09:00', office_end: '20:00' };

test('freeMinutes: office time minus bookings; on today, time already gone is not free', () => {
  const b = [{ start: '10:00', end: '11:00' }, { start: '14:00', end: '14:45' }];
  assert.equal(freeMinutes(day, b, '2026-10-14', { date: '2026-10-13', minutes: 600 }), 11 * 60 - 105);
  assert.equal(freeMinutes(day, [], '2026-10-14', { date: '2026-10-14', minutes: 16 * 60 }), 4 * 60);
  // a booking already over is not subtracted twice
  assert.equal(freeMinutes(day, [{ start: '10:00', end: '11:00' }], '2026-10-14', { date: '2026-10-14', minutes: 16 * 60 }), 4 * 60);
  // a booking still running counts only for the time left
  assert.equal(freeMinutes(day, [{ start: '15:00', end: '17:00' }], '2026-10-14', { date: '2026-10-14', minutes: 16 * 60 }), 3 * 60);
  assert.equal(freeMinutes(day, [], '2026-10-13', { date: '2026-10-14', minutes: 600 }), 0, 'a past day has nothing free');
});

test('freeText', () => {
  assert.equal(freeText(0), 'Full');
  assert.equal(freeText(45), 'Free 45 min');
  assert.equal(freeText(120), 'Free 2 h');
  assert.equal(freeText(375), 'Free 6 h 15');
  assert.equal(freeText(660), 'Free all day');
  assert.equal(freeText(660, 660), 'Free all day');
});
