// Zoho Cliq /bookroom and the "Rooms" widget: the Cliq scripts only pass through what these return.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeApp } = require('./fakeCatalyst');
const cliq = require('../services/cliqService');
const svc = require('../services/bookingService');
const { listRooms } = require('../services/roomService');
const { nowIST } = require('../lib/time');

const day = require('./helpers').nextWorkday();
const asha = { email: 'asha.rao@example.com', name: 'Asha', zuid: '101', isAdmin: false };

test.beforeEach(() => { delete require.cache[require.resolve('../services/userService')]; });

async function setup() {
  const app = createFakeApp();
  for (const [email, zuid] of [['asha.rao@example.com', '101'], ['maya.iyer@example.com', '202']]) {
    await app.datastore().table('OrgUsers').insertRow({ email, full_name: email.split('.')[0], zuid, is_active: true });
  }
  // As in the office: Sales Cabin seats 6, Meeting Room 10.
  const seeded = await listRooms(app);
  await app.datastore().table('Rooms').updateRow({ ROWID: seeded.find((r) => r.name === 'Sales Cabin').id, max_people: 6 });
  const rooms = await listRooms(app);
  return { app, rooms, meeting: rooms.find((r) => r.name === 'Meeting Room'), sales: rooms.find((r) => r.name === 'Sales Cabin') };
}
const sel = (value) => ({ label: String(value), value: String(value) });
const values = (extra = {}) => ({
  title: 'Sprint review', date: day, start: sel('10:00'), duration: sel('60'), room: sel('any'), people: [], meeting_type: sel('INTERNAL'), client_name: '', purpose: 'Review the sprint', online: false, ...extra,
});

test('quick text: day, time and length are read, the rest is the title', () => {
  const now = { date: '2026-10-12', minutes: 600 };
  assert.deepEqual(cliq.parseQuick('tomorrow 3pm 1h Sprint review', now), {
    date: '2026-10-13', start: '15:00', duration: 60, title: 'Sprint review',
  });
  assert.deepEqual(cliq.parseQuick('15:30 45m', now), { start: '15:30', duration: 45 });
  assert.deepEqual(cliq.parseQuick('14/10 9:15am 1.5h Demo call', now), {
    date: '2026-10-14', start: '09:15', duration: 90, title: 'Demo call',
  });
  assert.deepEqual(cliq.parseQuick('', now), {});
});

test('the form: every field the web app asks for, filled in from quick text, submitted to the Cliq function', async () => {
  const { app, sales } = await setup();
  const form = await cliq.bookingForm(app, asha, {
    date: day, start: '15:00', duration: 90, title: 'Demo', room_id: sales.id,
  });
  assert.equal(form.type, 'form');
  assert.deepEqual(form.action, { type: 'invoke.function', name: 'roombookingsubmit' });
  process.env.CLIQ_FUNCTION_OWNER = 'asha.rao@example.com';
  try {
    // The submit function is personal to its creator (Asha): his own form needs nothing more, while
    // anyone else's form must name him as owner or Cliq can't run it ("Something went wrong").
    assert.deepEqual((await cliq.bookingForm(app, asha, {})).action, { type: 'invoke.function', name: 'roombookingsubmit' });
    const maya = { email: 'maya.iyer@example.com', name: 'Maya', zuid: '202', isAdmin: false };
    // Everyone gets the same form; people @mentioned in the command are filled in.
    const theirs = await cliq.bookingForm(app, maya, {}, ['101']);
    assert.deepEqual(theirs.action, { type: 'invoke.function', name: 'roombookingsubmit' });
    assert.equal(theirs.inputs.find((i) => i.name === 'people').value, '101');
    const w = await cliq.widget(app, asha, {});
    // Cliq rejects an owner key on widget buttons ("Extra key owner found in the JSON").
    assert.ok(w.sections[0].elements.filter((e) => e.type === 'buttons').every((e) => e.buttons.every((b) => !('owner' in b))));
  } finally { delete process.env.CLIQ_FUNCTION_OWNER; }
  const f = Object.fromEntries(form.inputs.map((i) => [i.name, i]));
  assert.deepEqual(Object.keys(f), ['title', 'date', 'start', 'duration', 'room', 'people', 'meeting_type', 'client_name', 'purpose', 'online']);
  assert.deepEqual([f.title.value, f.date.value, f.start.value, f.duration.value, f.room.value], ['Demo', day, '15:00', '90', String(sales.id)]);
  assert.equal(f.room.options[0].value, 'any');
  assert.equal(f.people.data_source, 'contacts');
  assert.ok(form.inputs.every((i) => i.value === undefined || typeof i.value !== 'number'), 'Cliq select values are strings');
});

test('the form never offers a start time that has already passed today', async () => {
  const { app } = await setup();
  const now = nowIST();
  const form = await cliq.bookingForm(app, asha, {});
  const f = Object.fromEntries(form.inputs.map((i) => [i.name, i]));
  if (f.date.value === now.date) {
    const first = f.start.options[0].value;
    assert.ok(Number(first.slice(0, 2)) * 60 + Number(first.slice(3)) >= Math.floor(now.minutes / 15) * 15);
  } else {
    assert.ok(f.date.value > now.date, 'after hours the form moves to the next day');
  }
});

test('form answers in any Cliq shape become a booking request; Cliq people are matched by their Zoho id', async () => {
  const { app } = await setup();
  const body = await cliq.bookingBody(app, values({
    date: `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}`, people: [{ label: 'Maya', value: '202' }], online: 'true', duration: '45',
  }));
  assert.deepEqual(body, {
    title: 'Sprint review', date: day, start: '10:00', duration_minutes: 45, room: 'any', participants: ['maya.iyer@example.com'],
    meeting_type: 'INTERNAL', client_name: '', purpose: 'Review the sprint', online_mode: 'ZOHO',
  });
  assert.deepEqual((await cliq.bookingBody(app, values({ people: '202, maya.iyer@example.com' }))).participants, ['maya.iyer@example.com']);
  await assert.rejects(cliq.bookingBody(app, values({ people: ['999'] })), /aren't in Room Booking/);
});

test('"Any free room" books the smallest room that fits and is free; the reply says what was booked', async () => {
  const { app, sales, meeting } = await setup();
  const reply = await cliq.submitForm(app, asha, values());
  assert.equal(reply.type, undefined, JSON.stringify(reply));
  assert.match(reply.text, /^✅ /);
  assert.match(reply.text, /Booked Sales Cabin: .* 10:00–11:00, "Sprint review"\. Details are on their way/);
  const again = await cliq.submitForm(app, asha, values({ title: 'Second', start: sel('11:00'), people: [sel('202')] }));
  assert.match(again.text, /Booked Sales Cabin: .* 11:00–12:00, "Second"\. 1 person is invited\./);
  // Sales Cabin taken at 10:00 by someone else's meeting: Meeting Room is used instead.
  const other = { email: 'maya.iyer@example.com', name: 'Maya', zuid: '202', isAdmin: false };
  const third = await cliq.submitForm(app, other, values({ title: 'Third' }));
  assert.match(third.text, new RegExp(`Booked ${meeting.name}`));
  assert.ok(sales && meeting);
});

test('a taken slot: the reply says why and lists free alternatives (nothing booked)', async () => {
  const { app, sales } = await setup();
  const other = { email: 'maya.iyer@example.com', name: 'Maya', zuid: '202', isAdmin: false };
  await svc.createBooking(app, other, {
    room_id: sales.id, date: day, start: '10:00', duration_minutes: 60, title: 'Busy', meeting_type: 'INTERNAL', purpose: 'x', participants: [],
  });
  const reply = await cliq.submitForm(app, asha, values({ room: sel(sales.id) }));
  assert.deepEqual(Object.keys(reply).sort(), ['text', 'type']);
  assert.equal(reply.type, 'form_error');
  assert.match(reply.text, /^Sales Cabin is already allocated 10:00–11:00 to Maya \("Busy"\)\. Free: [^.]*\d\d:\d\d/);
  assert.ok(reply.text.length <= 100, `${reply.text.length}: ${reply.text}`);
  assert.doesNotMatch(reply.text, /\.\./);
});

test('missing or wrong answers come back as a plain message, not an error', async () => {
  const { app } = await setup();
  const reply = await cliq.submitForm(app, asha, values({ purpose: '' }));
  assert.deepEqual([reply.type, reply.text], ['form_error', 'Purpose of the meeting is required.']);
  const client = await cliq.submitForm(app, asha, values({ meeting_type: sel('CLIENT') }));
  assert.match(client.text, /^Client name is required/);
});

test('widget: two tabs; "Rooms now" has a line per room and Book buttons for the Cliq widget function', async () => {
  const { app } = await setup();
  const w = await cliq.widget(app, asha, {});
  assert.equal(w.type, 'applet');
  assert.deepEqual(w.tabs.map((t) => t.id), ['rooms', 'mine']);
  assert.equal(w.active_tab, 'rooms');
  const els = w.sections[0].elements;
  assert.equal(els.filter((e) => e.type === 'text').length, 2);
  assert.ok(els.filter((e) => e.type === 'text').every((e) => /\*(Meeting Room|Sales Cabin)\*/.test(e.text)));
  const buttons = els.find((e) => e.type === 'buttons').buttons;
  assert.ok(buttons.length <= 5);
  assert.ok(buttons.every((b) => b.type === 'invoke.function' && b.name === 'roombookingwidget' && /^book(:\d+:\d{4})?$/.test(b.id)));
  assert.equal(buttons[buttons.length - 1].id, 'book');
});

test('widget: "My meetings" lists the next meetings with what you still need to do', async () => {
  const { app, sales } = await setup();
  const other = { email: 'maya.iyer@example.com', name: 'Maya', zuid: '202', isAdmin: false };
  await svc.createBooking(app, other, {
    room_id: sales.id, date: day, start: '12:00', duration_minutes: 30, title: 'Plan Q4', meeting_type: 'INTERNAL', purpose: 'x', participants: ['asha.rao@example.com'],
  });
  const w = await cliq.widget(app, asha, { tab: 'mine' });
  assert.equal(w.active_tab, 'mine');
  const text = w.sections[0].elements.filter((e) => e.type === 'text').map((e) => e.text).join('\n');
  assert.match(text, /\*Plan Q4\*/);
  assert.match(text, /12:00–12:30, Sales Cabin\. Waiting for your answer\./);
});

test('widget buttons open the booking form, filled in for that room and time', async () => {
  const { app, sales } = await setup();
  const form = await cliq.widgetAction(app, asha, `book:${sales.id}:1000`);
  assert.equal(form.type, 'form');
  assert.equal(form.inputs.find((i) => i.name === 'room').value, String(sales.id));
  assert.equal((await cliq.widgetAction(app, asha, 'book')).inputs.find((i) => i.name === 'room').value, 'any');
  await assert.rejects(cliq.widgetAction(app, asha, 'delete:1'), /Unknown action/);
});

test('the form follows Cliq\'s field rules (Cliq rejects the whole form otherwise)', async () => {
  const { app } = await setup();
  const form = await cliq.bookingForm(app, asha, { title: 'x'.repeat(200) });
  const allowed = {
    text: ['type', 'name', 'label', 'placeholder', 'hint', 'mandatory', 'value', 'min_length', 'max_length'],
    textarea: ['type', 'name', 'label', 'placeholder', 'hint', 'mandatory', 'value', 'min_length', 'max_length'],
    date: ['type', 'name', 'label', 'placeholder', 'hint', 'mandatory', 'value', 'filter'],
    select: ['type', 'name', 'label', 'placeholder', 'hint', 'mandatory', 'value', 'options', 'multiple', 'max_selections'],
    native_select: ['type', 'name', 'label', 'placeholder', 'hint', 'mandatory', 'value', 'data_source', 'filter', 'multiple', 'max_selections'],
    toggle: ['type', 'name', 'label', 'hint', 'value'],
  };
  for (const i of form.inputs) {
    assert.ok(allowed[i.type], `${i.name}: unknown type ${i.type}`);
    for (const k of Object.keys(i)) assert.ok(allowed[i.type].includes(k), `${i.name}: Cliq does not accept "${k}" on ${i.type}`);
    if (i.type !== 'toggle') assert.ok(i.placeholder && i.placeholder.length <= 100, `${i.name}: placeholder is required (max 100)`);
    assert.ok(i.label.length <= 50, `${i.name}: label max 50`);
    assert.ok(!i.hint || i.hint.length <= 100, `${i.name}: hint max 100`);
    if (i.max_length !== undefined) assert.ok(i.max_length <= 100, `${i.name}: max_length max 100`);
    if (typeof i.value === 'string' && i.type === 'text') assert.ok(i.value.length <= 100, `${i.name}: value max 100`);
    if (i.type === 'select') {
      assert.ok(i.options.length <= 100);
      for (const o of i.options) assert.match(o.value, /^[A-Za-z0-9_\-@#.:]{1,100}$/, `${i.name}: option value ${o.value}`);
      assert.ok(i.options.some((o) => o.value === i.value), `${i.name}: default must be one of the options`);
    }
    if (i.max_selections !== undefined) assert.ok(i.max_selections <= 10);
  }
  assert.ok(form.title.length <= 50 && form.hint.length <= 100 && form.name.length <= 50);
});

test('while testing (CLIQ_ALLOWED_USERS set), only those people can use Room Booking in Cliq; others are told politely', async () => {
  const { app } = await setup();
  const other = { email: 'someone@example.com', name: 'Someone', zuid: '303', isAdmin: false };
  process.env.CLIQ_ALLOWED_USERS = 'asha.rao@example.com, maya.iyer@example.com';
  try {
    assert.equal((await cliq.bookingForm(app, asha, {})).type, 'form');
    const form = await cliq.bookingForm(app, other, {});
    assert.equal(form.type, undefined);
    assert.match(form.text, /not available in Cliq yet/);
    const sub = await cliq.submitForm(app, other, values());
    assert.deepEqual([sub.type, sub.text], ['form_error', 'Room Booking is not available in Cliq yet. Please use the Room Booking app for now.']);
    assert.equal(app.tables.Bookings ? app.tables.Bookings.length : 0, 0, 'nothing booked');
    const w = await cliq.widget(app, other, {});
    assert.match(w.sections[0].elements.map((e) => e.text).join(' '), /not available in Cliq yet/);
    assert.match((await cliq.widgetAction(app, other, 'book')).text, /not available in Cliq yet/);
  } finally { delete process.env.CLIQ_ALLOWED_USERS; }
  assert.equal((await cliq.bookingForm(app, other, {})).type, 'form', 'no list = everyone');
});

test('quick text: @mentions (any Cliq form) are people, not part of the title', () => {
  const now = { date: '2026-10-12', minutes: 600 };
  assert.equal(cliq.parseQuick('3pm 1h Sprint review @Asha {@10000000002}', now).title, 'Sprint review');
});

test('a long reason is cut to one short sentence and two alternatives (Cliq shows "Something went wrong" for long form errors)', async () => {
  const { app, sales } = await setup();
  const other = { email: 'maya.iyer@example.com', name: 'Maya', zuid: '202', isAdmin: false };
  await svc.createBooking(app, asha, {
    room_id: sales.id, date: day, start: '10:00', duration_minutes: 30, title: 'A very long meeting title that goes on and on for a while', meeting_type: 'INTERNAL', purpose: 'x', participants: [],
  });
  const reply = await cliq.submitForm(app, asha, values({ start: sel('10:00'), duration: sel('30') }));
  assert.equal(reply.type, 'form_error');
  assert.ok(reply.text.length <= 100, `${reply.text.length}: ${reply.text}`);
  assert.match(reply.text, /^You already have another meeting at this time\. Free: /);
  assert.ok(other);
});

test('widget for everyone but the function creator: Book buttons open the app (Cliq runs widget-button functions only for their creator)', async () => {
  const { app } = await setup();
  const maya = { email: 'maya.iyer@example.com', name: 'Maya', zuid: '202', isAdmin: false };
  process.env.CLIQ_FUNCTION_OWNER = 'asha.rao@example.com';
  process.env.APP_URL = 'https://rooms.example/app/';
  try {
    const mine = await cliq.widget(app, asha, {});
    assert.ok(mine.sections[0].elements.find((e) => e.type === 'buttons').buttons.every((b) => b.type === 'invoke.function'), 'creator keeps the form buttons');
    const theirs = await cliq.widget(app, maya, {});
    const els = theirs.sections[0].elements;
    const buttons = els.filter((e) => e.type === 'buttons').flatMap((e) => e.buttons);
    assert.ok(buttons.length > 0 && buttons.every((b) => b.type === 'open.url' && b.url.startsWith('https://rooms.example/app/schedule')), JSON.stringify(buttons));
    assert.ok(els.some((e) => e.type === 'text' && /\/bookroom/.test(e.text)));
    const minesTab = await cliq.widget(app, maya, { tab: 'mine' });
    assert.ok(minesTab.sections[0].elements.filter((e) => e.type === 'buttons').flatMap((e) => e.buttons).every((b) => b.type === 'open.url'));
  } finally { delete process.env.CLIQ_FUNCTION_OWNER; delete process.env.APP_URL; }
});
