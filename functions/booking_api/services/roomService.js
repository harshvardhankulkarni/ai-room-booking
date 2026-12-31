const cfg = require('../lib/config');
const { badRequest, notFound } = require('../lib/errors');
const {
  query, selectAll, table, isDuplicateError, sqlId,
} = require('../lib/db');

const bool = (v) => v === true || v === 'true';

const toRoom = (r) => ({
  id: r.ROWID,
  name: r.name,
  location: r.location || '',
  floor: r.floor || '',
  max_people: Number(r.max_people) || cfg.MAX_PEOPLE,
  amenities: r.amenities || '',
  is_active: bool(r.is_active),
  is_deleted: bool(r.is_deleted),
});

// First run only: create the two default rooms once (a Settings flag stops re-seeding after deletes).
async function seedOnce(app) {
  const [flag] = await query(app, 'Settings', "SELECT ROWID FROM Settings WHERE setting_key = 'rooms_seeded'");
  if (flag) return;
  for (const r of cfg.DEFAULT_ROOMS) {
    try {
      await table(app, 'Rooms').insertRow({ ...r, is_active: true, is_deleted: false });
    } catch (e) {
      console.warn('seed room skipped:', e && e.message); // Rooms.name is UNIQUE: a concurrent seed fails quietly
    }
  }
  try {
    await table(app, 'Settings').insertRow({ setting_key: 'rooms_seeded', value: 'true' });
  } catch (e) {
    console.warn('seed flag skipped:', e && e.message);
  }
}

/**
 * Rooms for booking (active only), for admin (includeInactive) or for history/report names (includeDeleted).
 * Deleted rooms are archived, not removed, when they have past meetings, so reports keep their names.
 */
async function listRooms(app, { includeInactive = false, includeDeleted = false } = {}) {
  let rows = await selectAll(app, 'Rooms');
  if (!rows.length) {
    await seedOnce(app);
    rows = await selectAll(app, 'Rooms');
  }
  return rows.map(toRoom)
    .filter((r) => includeDeleted || !r.is_deleted)
    .filter((r) => includeInactive || includeDeleted || r.is_active)
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function getRoom(app, id) {
  const rows = await query(app, 'Rooms', `SELECT * FROM Rooms WHERE ROWID = ${sqlId(id)}`);
  if (!rows.length || bool(rows[0].is_deleted)) throw notFound('Room not found');
  return toRoom(rows[0]);
}

function roomFields(body) {
  const name = String(body.name || '').trim();
  if (!name) throw badRequest('Room name is required');
  if (name.length > 80) throw badRequest('Room name is too long (max 80 characters)');
  const max = Number(body.max_people || cfg.MAX_PEOPLE);
  if (!Number.isInteger(max) || max < 1 || max > cfg.MAX_PEOPLE) throw badRequest(`Max people must be 1–${cfg.MAX_PEOPLE}`);
  return {
    name,
    location: String(body.location || '').trim().slice(0, 200),
    floor: String(body.floor || '').trim().slice(0, 40),
    amenities: String(body.amenities || '').trim().slice(0, 250),
    max_people: max,
    is_active: body.is_active !== false,
  };
}

async function save(fn, name) {
  try {
    return await fn();
  } catch (e) {
    if (isDuplicateError(e)) throw badRequest(`A room named "${name}" already exists`);
    throw e;
  }
}

async function createRoom(app, body) {
  const fields = roomFields(body);
  return toRoom(await save(() => table(app, 'Rooms').insertRow({ ...fields, is_deleted: false }), fields.name));
}

async function updateRoom(app, id, body) {
  await getRoom(app, id);
  const fields = roomFields(body);
  return toRoom(await save(() => table(app, 'Rooms').updateRow({ ROWID: id, ...fields }), fields.name));
}

async function setActive(app, id, active) {
  await getRoom(app, id);
  return toRoom(await table(app, 'Rooms').updateRow({ ROWID: id, is_active: Boolean(active) }));
}

/**
 * Delete a room. Rooms with meeting history are archived (hidden everywhere, name kept for reports,
 * and renamed so the name can be reused); never-used rooms are removed completely.
 */
async function deleteRoom(app, id) {
  const room = await getRoom(app, id);
  const used = await query(app, 'Bookings', `SELECT ROWID FROM Bookings WHERE room_id = ${sqlId(id)} LIMIT 1`);
  if (!used.length) {
    await table(app, 'Rooms').deleteRow(room.id);
    return { id: room.id, name: room.name, deleted: 'removed' };
  }
  const stamp = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
  await table(app, 'Rooms').updateRow({
    ROWID: room.id, is_active: false, is_deleted: true, name: `${room.name} (removed ${stamp} #${room.id})`.slice(0, 100),
  });
  return { id: room.id, name: room.name, deleted: 'archived' };
}

module.exports = {
  listRooms, getRoom, createRoom, updateRoom, setActive, deleteRoom,
};
