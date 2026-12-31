// Read-only check that every Data Store table the app needs exists (README §1).
// Used right after deploying: a missing table otherwise shows only as "Something went wrong".
const TABLES = ['Rooms', 'OrgUsers', 'Bookings', 'BookingParticipants', 'BookingSlots', 'NotificationOutbox', 'Holidays', 'Settings', 'AuditLog'];

// Only these mean the table really is missing; anything else (e.g. a usage limit) is reported as itself.
const MISSING = /no such table|unkn?own table|invalid table/i;

async function checkSetup(app) {
  const tables = await Promise.all(TABLES.map(async (table) => {
    try {
      await app.zcql().executeZCQLQuery(`SELECT ROWID FROM ${table} LIMIT 1`);
      return { table, ok: true };
    } catch (e) {
      const error = String((e && e.message) || e).slice(0, 300);
      return { table, ok: false, missing: MISSING.test(error), error };
    }
  }));
  const missing = tables.filter((t) => t.missing).map((t) => t.table);
  const other = tables.find((t) => !t.ok && !t.missing);
  return {
    ok: tables.every((t) => t.ok), missing, tables, ...(other ? { error: other.error } : {}),
  };
}

module.exports = { checkSetup, TABLES };
