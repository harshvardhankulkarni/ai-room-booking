const test = require('node:test');
const assert = require('node:assert');
const { checkSetup, TABLES } = require('../services/setupService');

// A Data Store where some tables were never created: ZCQL fails for them like Catalyst does.
function appWithout(missing) {
  return {
    zcql: () => ({
      executeZCQLQuery: async (sql) => {
        const name = /FROM (\w+)/.exec(sql)[1];
        if (missing.includes(name)) throw new Error(`Invalid table name ${name}`);
        return [];
      },
    }),
  };
}

test('setup check lists all nine tables and passes when every one exists', async () => {
  assert.deepStrictEqual(TABLES, ['Rooms', 'OrgUsers', 'Bookings', 'BookingParticipants', 'BookingSlots', 'NotificationOutbox', 'Holidays', 'Settings', 'AuditLog']);
  const res = await checkSetup(appWithout([]));
  assert.strictEqual(res.ok, true);
  assert.deepStrictEqual(res.missing, []);
  assert.strictEqual(res.tables.length, 9);
});

test('setup check names each missing table with the Data Store error', async () => {
  const res = await checkSetup(appWithout(['Settings', 'AuditLog']));
  assert.strictEqual(res.ok, false);
  assert.deepStrictEqual(res.missing, ['Settings', 'AuditLog']);
  const settings = res.tables.find((t) => t.table === 'Settings');
  assert.strictEqual(settings.ok, false);
  assert.match(settings.error, /Invalid table name Settings/);
  assert.strictEqual(res.tables.find((t) => t.table === 'Rooms').ok, true);
});

test('a usage-limit (or any non-table) error is reported as itself, not as a missing table', async () => {
  const app = {
    zcql: () => ({
      executeZCQLQuery: async () => {
        const e = new Error('You have exhausted the free tier allowance for Datastore - Fetch.');
        e.code = 'FREE_USAGE_LIMIT_REACHED';
        throw e;
      },
    }),
  };
  const res = await checkSetup(app);
  assert.equal(res.ok, false);
  assert.deepEqual(res.missing, [], 'the tables do exist');
  assert.match(res.error, /free tier allowance/);
});
