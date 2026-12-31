const test = require('node:test');
const assert = require('node:assert/strict');
const t = require('../lib/time');

test('slotKeys covers [start, end) in 15-min steps', () => {
  assert.deepEqual(t.slotKeys('7', '2026-10-07', 600, 660), [
    '7_20261007_1000', '7_20261007_1015', '7_20261007_1030', '7_20261007_1045',
  ]);
});

test('back-to-back meetings share no slot; overlapping ones do', () => {
  const a = t.slotKeys('1', '2026-10-07', 600, 660); // 10:00–11:00
  const b = t.slotKeys('1', '2026-10-07', 660, 720); // 11:00–12:00
  const c = t.slotKeys('1', '2026-10-07', 630, 690); // 10:30–11:30
  assert.equal(a.filter((k) => b.includes(k)).length, 0);
  assert.ok(a.some((k) => c.includes(k)));
});

test('nowIST shifts UTC by +05:30', () => {
  const n = t.nowIST(Date.UTC(2026, 9, 7, 20, 0, 0)); // 20:00 UTC = 01:30 IST next day
  assert.equal(n.date, '2026-10-08');
  assert.equal(n.minutes, 90);
  assert.equal(n.stamp, '2026-10-08 01:30:00');
});

test('time helpers', () => {
  assert.equal(t.toMinutes('09:45'), 585);
  assert.ok(Number.isNaN(t.toMinutes('24:00')));
  assert.equal(t.fromMinutes(585), '09:45');
  assert.equal(t.isValidDate('2026-02-30'), false);
  assert.equal(t.addMinutes('2026-10-07 23:50:00', 15), '2026-10-08 00:05:00');
  assert.equal(t.eachDate('2026-10-05', '2026-10-11').length, 7);
});

test('working days: Mon–Fri plus 1st, 3rd and 5th Saturday of the month', () => {
  const work = (d) => t.isWorkingDay(d, [1, 2, 3, 4, 5], [1, 3, 5]);
  // October 2026 Saturdays: 3 (1st), 10 (2nd), 17 (3rd), 24 (4th), 31 (5th)
  assert.deepEqual(['2026-10-03', '2026-10-10', '2026-10-17', '2026-10-24', '2026-10-31'].map(work), [true, false, true, false, true]);
  assert.equal(work('2026-10-04'), false); // Sunday
  assert.equal(work('2026-10-05'), true); // Monday
  assert.equal(t.isWorkingDay('2026-10-03', [1, 2, 3, 4, 5], []), false); // Saturdays switched off
});

test('WORKING_SATURDAYS setting: unset, empty or "none" = no Saturdays; "1,3,5" turns those back on', () => {
  const load = (v) => {
    const saved = process.env.WORKING_SATURDAYS;
    if (v === undefined) delete process.env.WORKING_SATURDAYS; else process.env.WORKING_SATURDAYS = v;
    delete require.cache[require.resolve('../lib/config')];
    const c = require('../lib/config');
    if (saved === undefined) delete process.env.WORKING_SATURDAYS; else process.env.WORKING_SATURDAYS = saved;
    delete require.cache[require.resolve('../lib/config')];
    return c.WORKING_SATURDAYS;
  };
  assert.deepEqual(load(undefined), []);
  assert.deepEqual(load(''), []);
  assert.deepEqual(load('none'), []);
  assert.deepEqual(load('1,3,5'), [1, 3, 5]);
});
