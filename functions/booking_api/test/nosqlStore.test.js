// Behaviour that only the NoSQL backend (lib/nosqlStore) has: where rows are filed, how they move,
// unique values, paging, and how many requests the common reads cost.
const test = require('node:test');
const assert = require('node:assert/strict');
const { withNoSql } = require('../lib/nosqlStore');
const { createFakeNoSqlTable } = require('./fakeNoSql');
const { isDuplicateError } = require('../lib/db');

function setup() {
  const nosqlTable = createFakeNoSqlTable();
  const app = withNoSql({ nosql: () => ({ table: () => nosqlTable }) });
  const t = (n) => app.datastore().table(n);
  const q = async (sql, table) => (await app.zcql().executeZCQLQuery(sql)).map((r) => r[table]);
  return { app, t, q, nosqlTable };
}

test('a booking moved to another month is found in the new month only, with its people', async () => {
  const { t, q } = setup();
  const b = await t('Bookings').insertRow({ room_id: '1', title: 'Plan', status: 'CONFIRMED', start_time: '2026-10-30 10:00:00', end_time: '2026-10-30 11:00:00' });
  await t('BookingParticipants').insertRow({ booking_id: b.ROWID, user_email: 'a@example.com', status: 'CONFIRMED', start_time: '2026-10-30 10:00:00' });
  await t('Bookings').updateRow({ ROWID: b.ROWID, start_time: '2026-11-02 10:00:00', end_time: '2026-11-02 11:00:00' });
  const parts = await q(`SELECT * FROM BookingParticipants WHERE booking_id = ${b.ROWID}`, 'BookingParticipants');
  await t('BookingParticipants').updateRow({ ROWID: parts[0].ROWID, start_time: '2026-11-02 10:00:00' });
  const oct = await q("SELECT * FROM Bookings WHERE start_time >= '2026-10-01 00:00:00' AND start_time <= '2026-10-31 23:59:59'", 'Bookings');
  const nov = await q("SELECT * FROM Bookings WHERE start_time >= '2026-11-01 00:00:00' AND start_time <= '2026-11-30 23:59:59'", 'Bookings');
  assert.deepEqual([oct.length, nov.length, nov[0].title], [0, 1, 'Plan']);
  const novPeople = await q("SELECT * FROM BookingParticipants WHERE status = 'CONFIRMED' AND start_time >= '2026-11-02 00:00:00' AND start_time <= '2026-11-02 23:59:59'", 'BookingParticipants');
  assert.equal(novPeople.length, 1);
  const byId = await q(`SELECT * FROM Bookings WHERE ROWID = ${b.ROWID}`, 'Bookings');
  assert.equal(byId[0].start_time, '2026-11-02 10:00:00');
});

test('unique values: a taken value is a duplicate error; deleting the row frees it', async () => {
  const { t, q } = setup();
  const r = await t('Rooms').insertRow({ name: 'Board Room', is_active: true });
  await assert.rejects(t('Rooms').insertRow({ name: 'Board Room' }), (e) => isDuplicateError(e));
  await t('Rooms').updateRow({ ROWID: r.ROWID, name: 'Board Room 2' });
  await t('Rooms').insertRow({ name: 'Board Room' }); // old name was released by the rename
  await t('Rooms').deleteRow(r.ROWID);
  await t('Rooms').insertRow({ name: 'Board Room 2' }); // and by the delete
  assert.equal((await q('SELECT * FROM Rooms', 'Rooms')).length, 2);
  const slot = await t('BookingSlots').insertRow({ booking_id: '5', room_id: '1', slot_key: '1_20261030_1000' });
  const found = await q("SELECT booking_id FROM BookingSlots WHERE slot_key = '1_20261030_1000'", 'BookingSlots');
  assert.equal(found[0].booking_id, '5');
  await t('BookingSlots').deleteRow(slot.ROWID);
  await t('BookingSlots').insertRow({ booking_id: '6', room_id: '1', slot_key: '1_20261030_1000' });
});

test('long lists come back complete across pages, in ROWID order, with LIMIT and keyset paging', async () => {
  const { t, q } = setup();
  for (let i = 0; i < 23; i += 1) await t('OrgUsers').insertRow({ email: `u${i}@example.com`, is_active: i % 2 === 0 });
  const all = await q('SELECT * FROM OrgUsers', 'OrgUsers');
  assert.equal(all.length, 23);
  const active = await q('SELECT email FROM OrgUsers WHERE is_active = true', 'OrgUsers');
  assert.equal(active.length, 12);
  const page = await q(`SELECT * FROM OrgUsers WHERE ROWID > ${all[9].ROWID} ORDER BY ROWID LIMIT 5`, 'OrgUsers');
  assert.deepEqual(page.map((r) => r.email), all.slice(10, 15).map((r) => r.email));
});

test('a day of the room grid costs at most 3 requests', async () => {
  const { t, q, nosqlTable } = setup();
  for (const h of ['09', '11', '14']) {
    const b = await t('Bookings').insertRow({ room_id: '1', status: 'CONFIRMED', start_time: `2026-10-30 ${h}:00:00`, end_time: `2026-10-30 ${h}:30:00` });
    await t('BookingParticipants').insertRow({ booking_id: b.ROWID, status: 'CONFIRMED', start_time: `2026-10-30 ${h}:00:00` });
  }
  await t('Rooms').insertRow({ name: 'Meeting Room' });
  const before = nosqlTable.requests;
  const range = "start_time >= '2026-10-30 00:00:00' AND start_time <= '2026-10-30 23:59:59'";
  await Promise.all([
    q(`SELECT * FROM Bookings WHERE ROWID > 0 AND status = 'CONFIRMED' AND ${range} ORDER BY ROWID LIMIT 300`, 'Bookings'),
    q(`SELECT * FROM BookingParticipants WHERE ROWID > 0 AND status = 'CONFIRMED' AND ${range} ORDER BY ROWID LIMIT 300`, 'BookingParticipants'),
    q('SELECT * FROM Rooms WHERE ROWID > 0 ORDER BY ROWID LIMIT 300', 'Rooms'),
  ]);
  assert.ok(nosqlTable.requests - before <= 3, `${nosqlTable.requests - before} requests`);
});

test('booleans and numbers come back usable; nulls stay null', async () => {
  const { t, q } = setup();
  const b = await t('Bookings').insertRow({ room_id: '1', status: 'CONFIRMED', start_time: '2026-10-30 10:00:00', checked_in: false, duration_minutes: 30, ended_at: null });
  const [row] = await q(`SELECT * FROM Bookings WHERE ROWID = ${b.ROWID}`, 'Bookings');
  assert.deepEqual([row.checked_in, row.duration_minutes, row.ended_at], [false, 30, null]);
  const notIn = await q("SELECT * FROM Bookings WHERE checked_in = false AND start_time >= '2026-10-30 00:00:00' AND start_time <= '2026-10-30 23:59:59'", 'Bookings');
  assert.equal(notIn.length, 1);
});

test('two writers producing the same id never overwrite each other', async (t) => {
  const { t: tb, q } = setup();
  // Freeze the clock and the randomness so both inserts compute the same first id.
  t.mock.method(Date, 'now', () => 1791500000000);
  t.mock.method(Math, 'random', () => 0.5);
  delete require.cache[require.resolve('../lib/nosqlStore')];
  const fresh = require('../lib/nosqlStore');
  const { createFakeNoSqlTable } = require('./fakeNoSql');
  const shared = createFakeNoSqlTable();
  const a = fresh.withNoSql({ nosql: () => ({ table: () => shared }) });
  delete require.cache[require.resolve('../lib/nosqlStore')];
  const b = require('../lib/nosqlStore').withNoSql({ nosql: () => ({ table: () => shared }) }); // a second instance: its own id counter
  const [x, y] = await Promise.all([
    a.datastore().table('Holidays').insertRow({ holiday_date: '2026-11-01', name: 'A' }),
    b.datastore().table('Holidays').insertRow({ holiday_date: '2026-11-02', name: 'B' }),
  ]);
  assert.notEqual(x.ROWID, y.ROWID);
  const rows = (await a.zcql().executeZCQLQuery('SELECT * FROM Holidays')).map((r) => r.Holidays.name).sort();
  assert.deepEqual(rows, ['A', 'B']);
  void tb; void q;
});

// Catalyst sometimes answers TOO_MANY_REQUESTS / INTERNAL_SERVER_ERROR under bursts; the store retries.
function flaky(table, { failFirst = 1, lostReply = false } = {}) {
  let left = failFirst;
  return new Proxy(table, {
    get(t, p) {
      const v = t[p];
      if (typeof v !== 'function' || !['insertItems', 'queryTable', 'fetchItem', 'updateItems', 'deleteItems'].includes(p)) return v;
      return async (...args) => {
        if (left > 0) {
          left -= 1;
          if (lostReply) await v.apply(t, args); // the write happened, but the reply never arrived
          const e = new Error('Concurrency limit reached for the feature COMPONENT');
          e.code = 'TOO_MANY_REQUESTS';
          throw e;
        }
        return v.apply(t, args);
      };
    },
  });
}

test('a busy answer from Catalyst is retried', async () => {
  const shared = createFakeNoSqlTable();
  const app = withNoSql({ nosql: () => ({ table: () => flaky(shared, { failFirst: 2 }) }) });
  const r = await app.datastore().table('Rooms').insertRow({ name: 'Board Room' });
  assert.ok(r.ROWID);
  assert.equal((await app.zcql().executeZCQLQuery('SELECT * FROM Rooms')).length, 1);
});

test('a lock whose reply was lost is recognised as ours on retry, not refused', async () => {
  const shared = createFakeNoSqlTable();
  const app = withNoSql({ nosql: () => ({ table: () => shared }) });
  const b = await app.datastore().table('BookingSlots').insertRow({ booking_id: '9', room_id: '1', slot_key: 'warm_up' });
  assert.ok(b.ROWID);
  // Now every first write of each kind succeeds silently but its reply is lost once.
  const lossy = withNoSql({ nosql: () => ({ table: () => flaky(shared, { failFirst: 1, lostReply: true }) }) });
  const slot = await lossy.datastore().table('BookingSlots').insertRow({ booking_id: '10', room_id: '1', slot_key: '1_20261030_1000' });
  assert.ok(slot.ROWID);
  const rows = (await app.zcql().executeZCQLQuery("SELECT * FROM BookingSlots WHERE slot_key = '1_20261030_1000'")).map((r) => r.BookingSlots);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].booking_id, '10');
});

test('query values: AND or a comma inside quotes stays part of the value; a broken value is refused', () => {
  const { parseSelect } = require('../lib/nosqlStore');
  assert.deepEqual(parseSelect("SELECT * FROM T WHERE a = 'x AND b >= y' AND c = 1").conds,
    [{ col: 'a', op: '=', value: 'x AND b >= y' }, { col: 'c', op: '=', value: 1 }]);
  assert.deepEqual(parseSelect("SELECT * FROM T WHERE a IN ('x,y','z')").conds, [{ col: 'a', op: 'IN', value: ['x,y', 'z'] }]);
  assert.throws(() => parseSelect("SELECT * FROM T WHERE a = 'x"), /Unsupported value/);
});
