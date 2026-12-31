const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeApp } = require('./fakeCatalyst');
const { nextWorkday } = require('./helpers');

const day = nextWorkday();
const org = { email: 'org@example.com', name: 'Org', isAdmin: false, via: 'web' };
const admin = { email: 'boss@example.com', name: 'Boss', isAdmin: true, via: 'web' };

function load() {
  for (const k of Object.keys(require.cache)) {
    if (k.includes('booking_api') && !k.includes('node_modules') && !/[\/]test[\/]/.test(k)) delete require.cache[k];
  }
  return { rooms: require('../services/roomService'), svc: require('../services/bookingService'), reports: require('../services/reportService') };
}
async function setup() {
  const m = load();
  const app = createFakeApp();
  for (const p of ['org', 'a', 'boss']) await app.datastore().table('OrgUsers').insertRow({ email: `${p}@example.com`, full_name: p, is_active: true });
  const list = await m.rooms.listRooms(app);
  return { ...m, app, meeting: list.find((r) => r.name === 'Meeting Room'), sales: list.find((r) => r.name === 'Sales Cabin') };
}
const req = (room, start) => ({
  room_id: room.id, date: day, start, duration_minutes: 60, title: 'Sync', meeting_type: 'INTERNAL', purpose: 'P', participants: [],
});

test('add / edit / duplicate names / deactivate / activate', async () => {
  const { rooms, app } = await setup();
  const board = await rooms.createRoom(app, { name: 'Board Room', max_people: 8, amenities: 'TV, Whiteboard' });
  await assert.rejects(rooms.createRoom(app, { name: 'Board Room' }), /already exists/);
  const edited = await rooms.updateRoom(app, board.id, { ...board, floor: '2', max_people: 6 });
  assert.deepEqual([edited.floor, edited.max_people], ['2', 6]);
  await rooms.setActive(app, board.id, false);
  assert.ok(!(await rooms.listRooms(app)).some((r) => r.id === board.id), 'inactive rooms are not bookable');
  assert.ok((await rooms.listRooms(app, { includeInactive: true })).some((r) => r.id === board.id), 'admin still sees it');
  await rooms.setActive(app, board.id, true);
  assert.ok((await rooms.listRooms(app)).some((r) => r.id === board.id));
});

test('delete: never-used room is removed; used room is archived and keeps its history name', async () => {
  const { rooms, svc, app, meeting, sales } = await setup();
  const spare = await rooms.createRoom(app, { name: 'Spare Room' });
  assert.equal((await rooms.deleteRoom(app, spare.id)).deleted, 'removed');
  assert.ok(!app.tables.Rooms.some((r) => r.ROWID === spare.id));

  const b = await svc.createBooking(app, org, req(sales, '10:00'));
  assert.equal(await svc.cancelForDisabledRoom(app, admin, sales.id, 'ROOM_REMOVED'), 1);
  const res = await rooms.deleteRoom(app, sales.id);
  assert.equal(res.deleted, 'archived');
  assert.deepEqual((await rooms.listRooms(app, { includeInactive: true })).map((r) => r.name), ['Meeting Room']);
  assert.match((await rooms.listRooms(app, { includeDeleted: true })).find((r) => r.id === sales.id).name, /^Sales Cabin \(removed/);
  assert.equal(JSON.parse(app.tables.NotificationOutbox.find((n) => n.type === 'BOOKING_CANCELLED').payload).reason, 'ROOM_REMOVED');
  await assert.rejects(rooms.getRoom(app, sales.id), /not found/);
  await assert.rejects(svc.createBooking(app, org, req(sales, '12:00')), /not found/);
  // Name is free again, and history still resolves the old room.
  await rooms.createRoom(app, { name: 'Sales Cabin' });
  assert.ok(app.tables.Bookings.find((x) => x.ROWID === b.id));
  assert.ok(meeting);
});

test('default rooms are seeded once, not again after everything is deleted', async () => {
  const { rooms, app, meeting, sales } = await setup();
  await rooms.deleteRoom(app, meeting.id);
  await rooms.deleteRoom(app, sales.id);
  assert.deepEqual(await rooms.listRooms(app), []);
});
