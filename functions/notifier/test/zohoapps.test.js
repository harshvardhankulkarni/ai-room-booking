// Zoho Calendar and Zoho Meeting through their own Catalyst connections (zoho_calender, zohomeetings).
// The calendar and the Meeting organization are found from the connected account, so no ids are configured.
const test = require('node:test');
const assert = require('node:assert/strict');

process.env.CALENDAR_ENABLED = 'true';
process.env.CALENDAR_CONNECTION = 'zoho_calender';
process.env.CALENDAR_UID = '';
process.env.MEETING_ENABLED = 'true';
process.env.MEETING_CONNECTION = 'zohomeetings';
process.env.MEETING_ZSOID = '';
process.env.MEETING_PRESENTER = '';

const fresh = (m) => { delete require.cache[require.resolve(m)]; return require(m); };
const asked = [];
const app = { connections: () => ({ getConnectionCredentials: async (name) => { asked.push(name); return { headers: { Authorization: `Zoho-oauthtoken ${name}` } }; } }) };

function fakeFetch(t, routes) {
  const calls = [];
  t.mock.method(global, 'fetch', async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET', headers: init.headers || {}, body: init.body });
    const hit = routes.find(([re]) => re.test(String(url)));
    const body = hit ? hit[1](String(url), init) : {};
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  });
  return calls;
}
const booking = {
  ROWID: '9', title: 'Q3 planning', purpose: 'Plan targets', meeting_type: 'INTERNAL', organizer_name: 'Olivia', organizer_email: 'org@example.com',
  start_time: '2026-10-09 10:00:00', end_time: '2026-10-09 11:00:00', duration_minutes: 60, online_mode: 'ZOHO',
};

test('calendar: uses the zoho_calender connection, finds the default calendar, and books the slot with everyone invited', async (t) => {
  const calendar = fresh('../channels/calendar');
  asked.length = 0;
  const calls = fakeFetch(t, [
    [/\/calendars$/, () => ({ calendars: [{ uid: 'other', isdefault: false }, { uid: 'cal-main', isdefault: true }] })],
    [/\/calendars\/cal-main\/events/, () => ({ events: [{ uid: 'ev1', etag: 111 }] })],
  ]);
  const ev = await calendar.createEvent(app, booking, 'Meeting Room', ['org@example.com', 'a@example.com']);
  assert.deepEqual(ev, { uid: 'ev1', etag: '111' });
  assert.ok(asked.every((n) => n === 'zoho_calender'), asked.join());
  const create = calls.find((c) => c.method === 'POST');
  assert.match(create.url, /\/calendars\/cal-main\/events\?eventdata=/);
  const data = JSON.parse(decodeURIComponent(create.url.split('eventdata=')[1]));
  assert.equal(data.title, 'Q3 planning');
  assert.equal(data.location, 'Meeting Room');
  assert.deepEqual(data.dateandtime, { timezone: 'Asia/Kolkata', start: '20261009T100000+0530', end: '20261009T110000+0530' });
  assert.deepEqual(data.attendees.map((a) => a.email), ['org@example.com', 'a@example.com']);
  assert.match(data.description, /Plan targets/);
  // the calendar lookup is remembered
  await calendar.updateEvent(app, { ...booking, calendar_event_id: 'ev1', calendar_etag: '111' }, 'Meeting Room', ['org@example.com']);
  assert.equal(calls.filter((c) => /\/calendars$/.test(c.url)).length, 1);
  const put = calls.find((c) => c.method === 'PUT');
  assert.match(put.url, /\/calendars\/cal-main\/events\/ev1\?eventdata=/);
  assert.equal(JSON.parse(decodeURIComponent(put.url.split('eventdata=')[1])).etag, '111');
});

test('zoho meeting: uses the zohomeetings connection and finds the organization and host from the account', async (t) => {
  const zmeeting = fresh('../channels/zmeeting');
  asked.length = 0;
  const calls = fakeFetch(t, [
    [/\/user\.json$/, () => ({ userDetails: { zsoid: 777, zuid: 555 } })],
    [/\/777\/sessions\.json$/, () => ({ session: { meetingKey: 1234, joinLink: 'https://meeting.zoho.in/join?key=1234' } })],
  ]);
  const m = await zmeeting.create(app, booking, 'Meeting Room', ['org@example.com'], '');
  assert.deepEqual(m, { key: '1234', link: 'https://meeting.zoho.in/join?key=1234' });
  assert.ok(asked.length && asked.every((n) => n === 'zohomeetings'));
  const post = calls.find((c) => c.method === 'POST');
  assert.equal(JSON.parse(post.body).session.presenter, '555', 'connected account hosts when the organizer has no Meeting id');
  assert.equal(zmeeting.applies(booking), true);
});

test('a Calendar failure is logged but never holds back the Cliq / email messages', async (t) => {
  const { createFakeApp } = require('../../booking_api/test/fakeCatalyst');
  const cliq = require('../channels/cliq');
  const mail = require('../channels/mail');
  const calendar = require('../channels/calendar');
  const zmeeting = require('../channels/zmeeting');
  const sent = [];
  t.mock.method(cliq, 'sendDM', async (a, r) => { sent.push(r.map((x) => x.email).join(',')); });
  t.mock.method(mail, 'send', async () => {});
  t.mock.method(calendar, 'createEvent', async () => { throw new Error('GET calendars → 401: INVALID_OAUTHTOKEN'); });
  t.mock.method(zmeeting, 'applies', () => false);
  t.mock.method(console, 'error', () => {});
  const notifier = fresh('../index');
  const fake = createFakeApp();
  const tb = (n) => fake.datastore().table(n);
  const room = await tb('Rooms').insertRow({ name: 'Meeting Room', max_people: 10, is_active: true });
  const b = await tb('Bookings').insertRow({ ...booking, ROWID: undefined, room_id: room.ROWID, status: 'CONFIRMED', online_mode: 'NONE' });
  await tb('BookingParticipants').insertRow({ booking_id: b.ROWID, user_email: 'org@example.com', user_name: 'Olivia', role: 'ORGANIZER', status: 'CONFIRMED' });
  const payload = {};
  await notifier.handle(fake, { type: 'BOOKING_CONFIRMED', booking_id: b.ROWID }, payload);
  assert.deepEqual(sent, ['org@example.com']);
  assert.match(payload.failed.calendar, /401/);
});

test('when someone declines, the calendar event is updated so they are no longer an attendee', async (t) => {
  const { createFakeApp } = require('../../booking_api/test/fakeCatalyst');
  const cliq = require('../channels/cliq');
  const mail = require('../channels/mail');
  const calendar = require('../channels/calendar');
  t.mock.method(cliq, 'sendDM', async () => {});
  t.mock.method(mail, 'send', async () => {});
  let attendees = null;
  t.mock.method(calendar, 'updateEvent', async (a, bk, room, emails) => { attendees = emails; return { uid: 'ev1', etag: '2' }; });
  const notifier = fresh('../index');
  const fake = createFakeApp();
  const tb = (n) => fake.datastore().table(n);
  const room = await tb('Rooms').insertRow({ name: 'Meeting Room', max_people: 10, is_active: true });
  const b = await tb('Bookings').insertRow({
    ...booking, ROWID: undefined, room_id: room.ROWID, status: 'CONFIRMED', online_mode: 'NONE', calendar_event_id: 'ev1', calendar_etag: '1',
  });
  await tb('BookingParticipants').insertRow({ booking_id: b.ROWID, user_email: 'org@example.com', user_name: 'Olivia', role: 'ORGANIZER', status: 'CONFIRMED' });
  await tb('BookingParticipants').insertRow({ booking_id: b.ROWID, user_email: 'c@example.com', user_name: 'Chetan', role: 'CO_PARTNER', status: 'DECLINED' });
  await notifier.handle(fake, { type: 'INVITE_RESPONSE', booking_id: b.ROWID }, { email: 'c@example.com', name: 'Chetan', response: 'DECLINED' });
  assert.deepEqual(attendees, ['org@example.com']);
});

test('calendar: the event id is read whichever field Zoho uses, and a reply without one is an error (not a silent skip)', async (t) => {
  const calendar = fresh('../channels/calendar');
  let reply = { events: [{ id: 'abc@zoho.in', etag: 5 }] };
  fakeFetch(t, [[/\/calendars$/, () => ({ calendars: [{ uid: 'cal-main', isdefault: true }] })], [/\/events/, () => reply]]);
  assert.deepEqual(await calendar.createEvent(app, booking, 'Meeting Room', ['org@example.com']), { uid: 'abc@zoho.in', etag: '5' });
  reply = { events: [{ eventid: 'xyz', etag: '6' }] };
  assert.equal((await calendar.createEvent(app, booking, 'Meeting Room', [])).uid, 'xyz');
  reply = { status: 'ok' };
  await assert.rejects(calendar.createEvent(app, booking, 'Meeting Room', []), /no event id.*status/);
});

test('calendar: update and delete use the event\'s current etag, read just before the change', async (t) => {
  const calendar = fresh('../channels/calendar');
  const calls = fakeFetch(t, [
    [/\/calendars$/, () => ({ calendars: [{ uid: 'cal-main', isdefault: true }] })],
    [/\/events\/ev1(\?|$)/, () => ({ events: [{ uid: 'ev1', etag: 999 }] })],
  ]);
  const b = { ...booking, calendar_event_id: 'ev1', calendar_etag: '' };
  await calendar.updateEvent(app, b, 'Meeting Room', ['org@example.com']);
  const put = calls.find((c) => c.method === 'PUT');
  assert.equal(JSON.parse(decodeURIComponent(put.url.split('eventdata=')[1])).etag, '999');
  await calendar.deleteEvent(app, b);
  const del = calls.find((c) => c.method === 'DELETE');
  assert.equal(del.headers.etag, '999');
});

test('calendar: event ids keep their @ in the URL (Zoho answers 404 to %40)', async (t) => {
  const calendar = fresh('../channels/calendar');
  const calls = fakeFetch(t, [
    [/\/calendars$/, () => ({ calendars: [{ uid: 'cal-main', isdefault: true }] })],
    [/\/events\//, () => ({ events: [{ uid: 'abc@zoho.in', etag: 7 }] })],
  ]);
  const b = { ...booking, calendar_event_id: 'abc@zoho.in', calendar_etag: '6' };
  await calendar.updateEvent(app, b, 'Meeting Room', []);
  await calendar.deleteEvent(app, b);
  const urls = calls.filter((c) => /\/events\//.test(c.url)).map((c) => c.url.split('?')[0]);
  assert.ok(urls.length >= 3);
  assert.ok(urls.every((u) => u.endsWith('/events/abc@zoho.in')), urls.join('\n'));
});

test('own account: calendar and meeting calls use the person\'s token (not a connection), with their own calendar and Meeting org', async (t) => {
  const calendar = fresh('../channels/calendar');
  const zmeeting = fresh('../channels/zmeeting');
  asked.length = 0;
  const calls = fakeFetch(t, [
    [/\/calendars$/, (u, init) => ({ calendars: [{ uid: init.headers.Authorization.includes('RAVI') ? 'cal-ravi' : 'cal-shared', isdefault: true }] })],
    [/\/events/, () => ({ events: [{ uid: 'e1@zoho.in', etag: 1 }] })],
    [/\/user\.json$/, (u, init) => ({ userDetails: init.headers.Authorization.includes('RAVI') ? { zsoid: 11, zuid: 900 } : { zsoid: 777, zuid: 555 } })],
    [/\/sessions\.json$/, () => ({ session: { meetingKey: 5, joinLink: 'https://meet.zoho.in/r' } })],
  ]);
  const ravi = { key: 'user:ravi@example.com', headers: { Authorization: 'Zoho-oauthtoken RAVI' }, zuid: '900' };
  await calendar.createEvent(app, booking, 'Meeting Room', ['a@example.com'], ravi);
  await calendar.createEvent(app, booking, 'Meeting Room', ['a@example.com']);
  const posts = calls.filter((c) => c.method === 'POST' && /\/events/.test(c.url));
  assert.match(posts[0].url, /\/calendars\/cal-ravi\/events/);
  assert.match(posts[1].url, /\/calendars\/cal-main\/events|\/calendars\/cal-shared\/events/);
  assert.equal(posts[0].headers.Authorization, 'Zoho-oauthtoken RAVI');
  await zmeeting.create(app, booking, 'Meeting Room', ['a@example.com'], '900', ravi);
  const s = calls.find((c) => /\/11\/sessions\.json$/.test(c.url));
  assert.ok(s, 'created in Ravi\'s own Meeting organization');
  assert.equal(JSON.parse(s.body).session.presenter, '900');
  assert.equal(s.headers.Authorization, 'Zoho-oauthtoken RAVI');
  assert.ok(!asked.length || asked.every((n) => n === 'zoho_calender' || n === 'zohomeetings'), 'shared calls still use connections');
});

test('an organizer booking alone in their own calendar: no empty attendee list (Zoho rejects [] with ARRAY_SIZE_OUT_OF_RANGE)', () => {
  const calendar = fresh('../channels/calendar');
  const zmeeting = fresh('../channels/zmeeting');
  const alone = calendar.eventData(booking, 'Meeting Room', []);
  assert.equal('attendees' in alone, false);
  assert.deepEqual(calendar.eventData(booking, 'Meeting Room', ['a@example.com']).attendees.map((a) => a.email), ['a@example.com']);
  const s = zmeeting.session({ ...booking, meeting_guests: '[]' }, 'Meeting Room', [], '900').session;
  assert.equal('participants' in s, false);
});

test('a meeting booked after its slot has started still gets a Zoho Meeting: it starts 2 minutes from now and ends on time', () => {
  const zmeeting = fresh('../channels/zmeeting');
  const b = { ...booking, start_time: '2026-10-12 16:30:00', end_time: '2026-10-12 17:30:00', duration_minutes: 60, meeting_guests: '[]' };
  const at = (ist) => Date.parse(`${ist.replace(' ', 'T')}Z`) - 330 * 60000;
  const late = zmeeting.session(b, 'Meeting Room', [], '900', at('2026-10-12 16:41:20')).session;
  assert.equal(late.startTime, 'Oct 12, 2026 04:44 PM'); // 16:41:20 + 2 min, rounded up to the minute
  assert.equal(late.duration, 46 * 60000); // until 17:30
  const early = zmeeting.session(b, 'Meeting Room', [], '900', at('2026-10-12 15:00:00')).session;
  assert.equal(early.startTime, 'Oct 12, 2026 04:30 PM');
  assert.equal(early.duration, 60 * 60000);
});

test('calendar invitations are emailed by Zoho Calendar (from the organizer\'s account) when the event is created, changed or cancelled', async (t) => {
  const calendar = fresh('../channels/calendar');
  const calls = fakeFetch(t, [
    [/\/calendars$/, () => ({ calendars: [{ uid: 'cal-main', isdefault: true }] })],
    [/\/calendars\/cal-main\/events/, () => ({ events: [{ uid: 'ev1', etag: 5 }] })],
  ]);
  const data = (c) => JSON.parse(new URL(c.url).searchParams.get('eventdata') || '{}');
  await calendar.createEvent(app, booking, 'Meeting Room', ['a@example.com']);
  assert.equal(data(calls.find((c) => c.method === 'POST')).notify_attendee, 1);
  const b = { ...booking, calendar_event_id: 'ev1', calendar_etag: '5' };
  await calendar.updateEvent(app, b, 'Meeting Room', ['a@example.com']);
  assert.equal(data(calls.find((c) => c.method === 'PUT')).notify_attendee, 1);
  await calendar.deleteEvent(app, b);
  assert.equal(data(calls.find((c) => c.method === 'DELETE')).notify_attendee, 1);
  // Nobody else invited: nothing to email.
  assert.equal('notify_attendee' in calendar.eventData(booking, 'Meeting Room', []), false);
});
