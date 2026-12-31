import test from 'node:test';
import assert from 'node:assert/strict';
import { roomStatus } from '../src/roomStatus.js';

const room = { id: 1 };
const data = (bookings) => ({
  date: '2026-10-13', closed: false, office_start: '09:00', office_end: '20:00', now: { date: '2026-10-13', minutes: 11 * 60 + 20 }, bookings,
});
const b = (over) => ({
  room_id: 1, start: '11:00', end: '11:30', organizer_name: 'Maya Iyer', organizer_email: 'maya@x.in', participants: [{ email: 'maya@x.in' }], ...over,
});
const me = { email: 'asha@x.in' };

test('someone else is using the room: "In use", with their name, state busy', () => {
  const s = roomStatus(data([b()]), room, me);
  assert.deepEqual([s.state, s.text, s.who], ['busy', 'In use until 11:30', 'Maya Iyer']);
});

test('my own meeting (host or invited) is "Your meeting", not a red busy state', () => {
  const host = roomStatus(data([b({ organizer_email: 'asha@x.in', organizer_name: 'Asha Rao' })]), room, me);
  assert.deepEqual([host.state, host.text, host.who], ['mine', 'Your meeting until 11:30', undefined]);
  const invited = roomStatus(data([b({ participants: [{ email: 'maya@x.in' }, { email: 'asha@x.in' }] })]), room, me);
  assert.equal(invited.state, 'mine');
});

test('without a signed-in person nothing counts as mine', () => {
  assert.equal(roomStatus(data([b({ organizer_email: 'asha@x.in' })]), room).state, 'busy');
});
