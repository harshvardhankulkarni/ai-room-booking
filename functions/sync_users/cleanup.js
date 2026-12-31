// Nightly cleanup that runs after the directory sync:
//  - people who left: their upcoming meetings are cancelled (organizer) or they are removed (co-partner)
//  - housekeeping: old slot locks, delivered notifications and very old audit entries are deleted
const crypto = require('crypto');

// Same person-lock key prefix as booking_api (one lock row per person per 15-min slot).
const personKey = (email) => `p${crypto.createHash('sha1').update(email).digest('hex').slice(0, 16)}_`;
const ist = (offsetMin = 0) => new Date(Date.now() + (330 + offsetMin) * 60000).toISOString().slice(0, 19).replace('T', ' ');
const esc = (v) => String(v).replace(/['"\\;]/g, '');
const DAY = 24 * 60;

// Catalyst row IDs are 64-bit: keep them as digit strings (Number() rounds IDs above 2^53).
const sqlId = (v) => { const s = String(v ?? '').trim(); return /^\d{1,19}$/.test(s) ? s : '0'; };

async function q(app, table, sql) {
  return ((await app.zcql().executeZCQLQuery(sql)) || []).map((r) => r[table]);
}
const t = (app, name) => app.datastore().table(name);

async function outbox(app, type, bookingId, payload) {
  await t(app, 'NotificationOutbox').insertRow({ type, booking_id: bookingId, payload: JSON.stringify(payload), status: 'PENDING', attempts: 0 });
}
async function audit(app, action, bookingId, details) {
  await t(app, 'AuditLog').insertRow({
    booking_id: String(bookingId), action, actor_email: 'system', actor_via: 'directory-sync', details: JSON.stringify(details), at: ist(),
  });
}

async function handleLeavers(app, emails) {
  const now = ist();
  let cancelled = 0;
  let removed = 0;
  for (const email of emails) {
    const e = esc(email);
    // Meetings they organize: cancel, free the room, tell the other participants.
    const own = await q(app, 'Bookings', `SELECT * FROM Bookings WHERE organizer_email = '${e}' AND status = 'CONFIRMED' AND start_time > '${now}'`);
    for (const b of own) {
      const parts = await q(app, 'BookingParticipants', `SELECT * FROM BookingParticipants WHERE booking_id = ${sqlId(b.ROWID)}`);
      const slots = await q(app, 'BookingSlots', `SELECT ROWID FROM BookingSlots WHERE booking_id = ${sqlId(b.ROWID)}`);
      for (const s of slots) await t(app, 'BookingSlots').deleteRow(s.ROWID);
      await t(app, 'Bookings').updateRow({ ROWID: b.ROWID, status: 'CANCELLED', cancel_reason: 'ORGANIZER_LEFT' });
      const keep = parts.filter((p) => p.status !== 'DECLINED'); // declined answers stay as they are
      if (keep.length) await t(app, 'BookingParticipants').updateRows(keep.map((p) => ({ ROWID: p.ROWID, status: 'CANCELLED' })));
      await outbox(app, 'BOOKING_CANCELLED', b.ROWID, {
        cancelled_by: 'System', reason: 'ORGANIZER_LEFT', recipients: keep.map((p) => p.user_email).filter((x) => x !== email),
      });
      await audit(app, 'CANCELLED', b.ROWID, { reason: 'organizer left', organizer: email });
      cancelled += 1;
    }
    // Meetings they attend: take them off the list so headcount and reports stay right.
    const seats = await q(app, 'BookingParticipants', `SELECT * FROM BookingParticipants WHERE user_email = '${e}' AND role = 'CO_PARTNER' AND status = 'CONFIRMED' AND start_time > '${now}'`);
    for (const p of seats) {
      await t(app, 'BookingParticipants').deleteRow(p.ROWID);
      const locks = await q(app, 'BookingSlots', `SELECT * FROM BookingSlots WHERE booking_id = ${sqlId(p.booking_id)}`);
      for (const l of locks) if (String(l.slot_key).startsWith(personKey(email))) await t(app, 'BookingSlots').deleteRow(l.ROWID);
      const [b] = await q(app, 'Bookings', `SELECT ROWID, headcount FROM Bookings WHERE ROWID = ${sqlId(p.booking_id)}`);
      if (b) await t(app, 'Bookings').updateRow({ ROWID: b.ROWID, headcount: Math.max(1, Number(b.headcount) - 1) });
      await outbox(app, 'PARTICIPANTS_CHANGED', p.booking_id, { added: [], removed: [email] });
      await audit(app, 'PEOPLE_CHANGED', p.booking_id, { removed: [email], reason: 'left organization' });
      removed += 1;
    }
  }
  return { cancelled, removed };
}

async function housekeeping(app) {
  let deleted = 0;
  // Slot locks are only needed until a meeting ends; keep a 2-day margin, scan a 7-day window each night.
  const ended = await q(app, 'Bookings', `SELECT ROWID FROM Bookings WHERE end_time < '${ist(-2 * DAY)}' AND end_time >= '${ist(-9 * DAY)}' LIMIT 300`);
  for (const b of ended) {
    const slots = await q(app, 'BookingSlots', `SELECT ROWID FROM BookingSlots WHERE booking_id = ${sqlId(b.ROWID)}`);
    for (const s of slots) { await t(app, 'BookingSlots').deleteRow(s.ROWID); deleted += 1; }
  }
  // Delivered notifications older than 30 days and audit entries older than a year.
  for (const r of await q(app, 'NotificationOutbox', `SELECT ROWID FROM NotificationOutbox WHERE status = 'DONE' AND CREATEDTIME < '${ist(-30 * DAY)}' LIMIT 300`)) {
    await t(app, 'NotificationOutbox').deleteRow(r.ROWID); deleted += 1;
  }
  for (const r of await q(app, 'AuditLog', `SELECT ROWID FROM AuditLog WHERE at < '${ist(-365 * DAY)}' LIMIT 300`)) {
    await t(app, 'AuditLog').deleteRow(r.ROWID); deleted += 1;
  }
  return deleted;
}

module.exports = { handleLeavers, housekeeping };
