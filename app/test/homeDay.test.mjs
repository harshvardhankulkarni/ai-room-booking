import test from 'node:test';
import assert from 'node:assert/strict';
import { dayIsOver } from '../src/homeDay.js';

const d = (over) => ({
  date: '2026-10-14', closed: '', office_start: '09:00', office_end: '20:00', min_duration: 15, now: { date: '2026-10-14', minutes: 11 * 60 }, ...over,
});

test('dayIsOver: true on a closed day, or when too little of today is left to book the shortest meeting', () => {
  assert.equal(dayIsOver(d()), false);
  assert.equal(dayIsOver(d({ closed: 'Weekend' })), true);
  assert.equal(dayIsOver(d({ now: { date: '2026-10-14', minutes: 20 * 60 } })), true);
  assert.equal(dayIsOver(d({ now: { date: '2026-10-14', minutes: 19 * 60 + 50 } })), true, 'only 10 min left, shortest meeting is 15');
  assert.equal(dayIsOver(d({ now: { date: '2026-10-14', minutes: 19 * 60 + 30 } })), false);
  assert.equal(dayIsOver(d({ date: '2026-10-15' })), false, 'another day is never "over"');
});
