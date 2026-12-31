const { table, selectAll } = require('./db');

// Notifications are queued here and delivered by the `notifier` job function (with retries),
// so the booking request never waits on Cliq / Calendar / Mail. Queuing also starts the notifier
// right away (once per request); the every-minute run is the safety net.
const NOTIFIER = process.env.NOTIFIER_FUNCTION || 'notifier';
const JOBPOOL = process.env.NOTIFIER_JOBPOOL || 'room_booking_jobs';
const kicked = new WeakSet();

async function kickNotifier(app) {
  if (kicked.has(app) || typeof app.jobScheduling !== 'function') return;
  kicked.add(app);
  try {
    await app.jobScheduling().job().submitJob({
      job_name: 'notify_now', target_type: 'Function', target_name: NOTIFIER, jobpool_name: JOBPOOL,
    });
  } catch (e) {
    console.warn('could not start the notifier now; the minute run will deliver', e && e.message);
  }
}

async function enqueue(app, type, bookingId, payload = {}) {
  try {
    await table(app, 'NotificationOutbox').insertRow({
      type,
      booking_id: bookingId,
      payload: JSON.stringify(payload),
      status: 'PENDING',
      attempts: 0,
    });
  } catch (e) {
    // A failed notification must never fail the booking itself.
    console.error('outbox enqueue failed', type, bookingId, e && e.message);
    return;
  }
  await kickNotifier(app);
}

// Admin view of recent notification jobs: what each one did (Cliq, Calendar, Meeting, CRM) and any errors.
async function integrationStatus(app, { limit = 30 } = {}) {
  const rows = await selectAll(app, 'NotificationOutbox', 'ROWID > 0');
  const big = (id) => BigInt(String(id).replace(/[^0-9]/g, '') || '0');
  return rows
    .sort((a, b) => (big(b.ROWID) > big(a.ROWID) ? 1 : -1))
    .slice(0, Math.min(Number(limit) || 30, 200))
    .map((r) => {
      let p = {};
      try { p = JSON.parse(r.payload || '{}'); } catch (e) { p = {}; }
      return {
        id: r.ROWID, type: r.type, booking_id: r.booking_id, status: r.status, attempts: Number(r.attempts || 0),
        at: r.MODIFIEDTIME || r.CREATEDTIME || '', done: Object.keys(p.done || {}), failed: p.failed || {}, error: r.last_error || '',
      };
    });
}

module.exports = { enqueue, integrationStatus };
