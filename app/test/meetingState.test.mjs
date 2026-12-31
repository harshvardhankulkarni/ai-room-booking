import test from 'node:test';
import assert from 'node:assert/strict';
import { meetingState } from '../src/meetingState.js';

const host = { email: 'asha@example.com', isAdmin: false };
const guest = { email: 'maya@example.com', isAdmin: false };
const admin = { email: 'boss@example.com', isAdmin: true };
const at = (hhmm, date = '2026-10-14') => ({ date, minutes: Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)) });

const meeting = (extra = {}) => ({
  id: '1', title: 'Plan', date: '2026-10-14', start: '10:00', end: '11:00', status: 'CONFIRMED', checked_in: false,
  organizer_email: 'asha@example.com', organizer_name: 'Asha', meeting_link: '', series_id: '', declined: [],
  participants: [
    { email: 'asha@example.com', name: 'Asha', role: 'ORGANIZER', response: 'ACCEPTED' },
    { email: 'maya@example.com', name: 'Maya', role: 'CO_PARTNER', response: 'ACCEPTED' },
  ],
  ...extra,
});

test('host, well before the start: change actions only', () => {
  const s = meetingState(meeting(), host, at('08:00'));
  assert.equal(s.phase, 'upcoming');
  assert.deepEqual(s.actions, ['reschedule', 'edit', 'host', 'cancel']);
  assert.equal(s.isHost, true);
});

test('host, 15 minutes before: "I\'m using the room" comes first, then release', () => {
  const s = meetingState(meeting(), host, at('09:45'));
  assert.deepEqual(s.actions.slice(0, 2), ['confirm', 'release']);
  assert.equal(s.primary, 'confirm');
  assert.equal(meetingState(meeting(), host, at('09:44')).primary, 'reschedule', 'not yet in the confirm window');
});

test('started but not confirmed: confirm or release (no extend/end until confirmed)', () => {
  const s = meetingState(meeting(), host, at('10:05'));
  assert.equal(s.phase, 'live');
  assert.deepEqual(s.actions, ['confirm', 'release']);
});

test('running and confirmed: extend, end, make someone else host; join when there is a link', () => {
  const s = meetingState(meeting({ checked_in: true, meeting_link: 'https://meet.zoho.in/x' }), host, at('10:30'));
  assert.deepEqual(s.actions, ['extend', 'end', 'handover', 'join']);
});

test('invited and not answered: accept / decline first', () => {
  const b = meeting({ participants: [meeting().participants[0], { email: 'maya@example.com', name: 'Maya', role: 'CO_PARTNER', response: 'INVITED' }] });
  const s = meetingState(b, guest, at('08:00'));
  assert.deepEqual(s.actions, ['accept', 'decline']);
  assert.equal(s.invited, true);
});

test('accepted attendee: can still say they can\'t make it; during the meeting can confirm and leave', () => {
  assert.deepEqual(meetingState(meeting(), guest, at('08:00')).actions, ['decline']);
  assert.deepEqual(meetingState(meeting(), guest, at('09:50')).actions, ['confirm', 'decline']);
  assert.deepEqual(meetingState(meeting({ checked_in: true }), guest, at('10:30')).actions, ['leave']);
});

test('admin who is not in the meeting can manage it, but not answer for the host', () => {
  assert.deepEqual(meetingState(meeting(), admin, at('08:00')).actions, ['reschedule', 'edit', 'host', 'cancel']);
  assert.deepEqual(meetingState(meeting({ checked_in: true }), admin, at('10:30')).actions, ['extend', 'end']);
});

test('series, declined people and no one to hand over to', () => {
  const b = meeting({
    series_id: 'S1',
    declined: [{ email: 'x@example.com', name: 'X' }],
    participants: [meeting().participants[0]],
  });
  assert.deepEqual(meetingState(b, host, at('08:00')).actions, ['reinvite', 'reschedule', 'edit', 'cancel', 'series']);
});

test('finished, cancelled or released meetings have no actions', () => {
  assert.equal(meetingState(meeting(), host, at('11:00')).phase, 'past');
  assert.deepEqual(meetingState(meeting(), host, at('11:00')).actions, []);
  assert.deepEqual(meetingState(meeting(), host, at('08:00', '2026-10-15')).actions, [], 'a later day is past too');
  const off = meetingState(meeting({ status: 'CANCELLED' }), host, at('08:00'));
  assert.deepEqual([off.phase, off.actions], ['off', []]);
});

test('person who left the meeting: no more actions for them', () => {
  const b = meeting({ checked_in: true, participants: [meeting().participants[0], { email: 'maya@example.com', name: 'Maya', role: 'CO_PARTNER', response: 'ACCEPTED', left_at: '10:20' }] });
  assert.deepEqual(meetingState(b, guest, at('10:30')).actions, []);
});

import { inviteCount } from '../src/meetingState.js';

test('inviteCount: upcoming confirmed meetings where I am invited and have not answered', () => {
  const me = { email: 'me@x.in' };
  const now = { date: '2026-10-14', minutes: 10 * 60 };
  const mk = (over) => ({
    id: 1, status: 'CONFIRMED', date: '2026-10-14', start: '14:00', end: '15:00', organizer_email: 'boss@x.in',
    participants: [{ email: 'boss@x.in', role: 'ORGANIZER' }, { email: 'me@x.in', role: 'CO_PARTNER', response: 'INVITED' }], ...over,
  });
  const accepted = mk({ id: 2, participants: [{ email: 'me@x.in', role: 'CO_PARTNER', response: 'ACCEPTED' }] });
  const hosted = mk({ id: 3, organizer_email: 'me@x.in' });
  const over = mk({ id: 4, start: '08:00', end: '09:00' });
  const cancelled = mk({ id: 5, status: 'CANCELLED' });
  assert.equal(inviteCount([mk(), accepted, hosted, over, cancelled], me, now), 1);
  assert.equal(inviteCount(null, me, now), 0);
  assert.equal(inviteCount([mk()], me, null), 0);
});

import { upcomingLabel } from '../src/meetingState.js';

test('upcomingLabel: relative, never repeating the date shown on the When row', () => {
  const now = { date: '2026-10-14', minutes: 600 };
  const b = (date, start) => ({ date, start });
  assert.equal(upcomingLabel(b('2026-10-14', '10:25'), now), 'Starts in 25 min');
  assert.equal(upcomingLabel(b('2026-10-14', '15:00'), now), 'Today');
  assert.equal(upcomingLabel(b('2026-10-15', '09:00'), now), 'Tomorrow');
  assert.equal(upcomingLabel(b('2026-10-20', '09:00'), now), 'In 6 days');
});
