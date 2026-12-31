// Append-only activity log: who did what to which booking (and admin changes). Never blocks the action.
const { table, selectAll, esc } = require('./db');
const { nowIST, isValidDate } = require('./time');

async function audit(app, actor, action, bookingId, details = {}) {
  try {
    await table(app, 'AuditLog').insertRow({
      booking_id: bookingId ? String(bookingId) : '',
      action,
      actor_email: (actor && actor.email) || 'system',
      actor_via: (actor && actor.via) || 'system',
      details: JSON.stringify(details).slice(0, 4000),
      at: nowIST().stamp,
    });
  } catch (e) {
    console.error('audit failed', action, bookingId, e && e.message);
  }
}

async function listAudit(app, { from, to, booking_id: bookingId, limit = 200 } = {}) {
  const where = [];
  if (bookingId) where.push(`booking_id = '${esc(bookingId)}'`);
  if (isValidDate(from)) where.push(`at >= '${from} 00:00:00'`);
  if (isValidDate(to)) where.push(`at <= '${to} 23:59:59'`);
  const rows = await selectAll(app, 'AuditLog', where.join(' AND '));
  return rows
    .sort((a, b) => String(b.at).localeCompare(String(a.at)) || (BigInt(b.ROWID) > BigInt(a.ROWID) ? 1 : -1))
    .slice(0, Math.min(Number(limit) || 200, 1000))
    .map((r) => {
      let details = {};
      try { details = JSON.parse(r.details || '{}'); } catch (e) { details = {}; }
      return {
        id: r.ROWID, at: String(r.at).slice(0, 19), action: r.action, booking_id: r.booking_id, actor: r.actor_email, via: r.actor_via, details,
      };
    });
}

module.exports = { audit, listAudit };
