const test = require('node:test');
const assert = require('node:assert/strict');
const { createPgStore } = require('../lib/pgStore');

test('dump returns every record grouped by table, with ROWIDs as strings', async () => {
  const seen = [];
  const pool = {
    query: async (sql) => {
      seen.push(sql);
      return {
        rows: [
          { t: 'Bookings', id: '12', data: { title: 'Standup' } },
          { t: 'Rooms', id: '1', data: { name: 'Meeting Room' } },
          { t: 'Rooms', id: '2', data: { name: 'Sales Cabin' } },
        ],
      };
    },
  };
  const out = await createPgStore(pool, 'roombooking_prod').dump();
  assert.match(seen[0], /from "roombooking_prod"\.records/i);
  assert.deepEqual(out, {
    Bookings: [{ title: 'Standup', ROWID: '12' }],
    Rooms: [{ name: 'Meeting Room', ROWID: '1' }, { name: 'Sales Cabin', ROWID: '2' }],
  });
});
