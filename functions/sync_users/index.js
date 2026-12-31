// Cron (nightly): mirror the Zoho One organization directory into OrgUsers so every
// employee can be picked as a co-partner and people who left are deactivated.
// Source: Zoho Cliq users API (Cliq is part of Zoho One and lists every org member).
const catalyst = require('zcatalyst-sdk-node');
const { zohoFetch } = require('./zoho');
const { handleLeavers, housekeeping } = require('./cleanup');

const domains = (process.env.ALLOWED_DOMAINS || 'example.com').split(',').map((d) => d.trim().toLowerCase());
const allowed = (email) => domains.includes(String(email).split('@')[1]);

async function fetchDirectory(app) {
  const api = process.env.CLIQ_API || 'https://cliq.zoho.in/api/v2';
  const users = [];
  let next = '';
  for (let page = 0; page < 100; page += 1) {
    const res = await zohoFetch(app, `${api}/users?fields=all&limit=100${next ? `&next_token=${encodeURIComponent(next)}` : ''}`);
    for (const u of res.data || []) {
      const email = String(u.email_id || u.email || '').toLowerCase();
      if (!email || !allowed(email)) continue;
      const status = String(u.status || u.user_status || 'active').toLowerCase();
      users.push({
        zuid: String(u.zuid || u.id || u.user_id || ''),
        email,
        full_name: u.display_name || u.name || [u.first_name, u.last_name].filter(Boolean).join(' ') || email,
        department: (u.department && (u.department.name || u.department)) || '',
        designation: (u.designation && (u.designation.name || u.designation)) || '',
        is_active: !['inactive', 'deactivated', 'disabled', 'deleted'].includes(status),
      });
    }
    next = res.next_token;
    if (!next || !res.has_more) break;
  }
  return users;
}

async function existingUsers(app) {
  const out = [];
  let last = '0';
  for (;;) {
    const rows = ((await app.zcql().executeZCQLQuery(`SELECT * FROM OrgUsers WHERE ROWID > ${last} ORDER BY ROWID LIMIT 300`)) || [])
      .map((r) => r.OrgUsers);
    out.push(...rows);
    if (rows.length < 300) return out;
    last = rows[rows.length - 1].ROWID;
  }
}

module.exports = async (cronDetails, context) => {
  const app = require('./nosqlStore').dataBackend(catalyst.initialize(context));
  try {
    const directory = await fetchDirectory(app);
    if (!directory.length) throw new Error('Directory returned no users; skipping so nobody is deactivated by mistake');
    const table = app.datastore().table('OrgUsers');
    const current = new Map((await existingUsers(app)).map((u) => [String(u.email).toLowerCase(), u]));
    const syncedAt = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 19).replace('T', ' ');
    const seen = new Set();
    const inserts = [];
    const updates = [];

    const leavers = [];
    const wasActive = (row) => String(row.is_active) === 'true';
    for (const u of directory) {
      seen.add(u.email);
      const row = current.get(u.email);
      if (!row) inserts.push({ ...u, synced_at: syncedAt });
      else {
        updates.push({ ROWID: row.ROWID, ...u, zuid: u.zuid || row.zuid, synced_at: syncedAt });
        if (wasActive(row) && !u.is_active) leavers.push(u.email);
      }
    }
    // People no longer in the directory lose access and disappear from the participant picker.
    for (const [email, row] of current) {
      if (!seen.has(email) && wasActive(row)) {
        updates.push({ ROWID: row.ROWID, is_active: false, synced_at: syncedAt });
        leavers.push(email);
      }
    }

    for (let i = 0; i < inserts.length; i += 100) await table.insertRows(inserts.slice(i, i + 100));
    for (let i = 0; i < updates.length; i += 100) await table.updateRows(updates.slice(i, i + 100));
    console.log(`OrgUsers sync: ${directory.length} in directory, ${inserts.length} added, ${updates.length} updated`);
    if (leavers.length) {
      const r = await handleLeavers(app, leavers);
      console.log(`Leavers ${leavers.join(', ')}: ${r.cancelled} meetings cancelled, removed from ${r.removed}`);
    }
    try {
      console.log(`Housekeeping: ${await housekeeping(app)} old rows deleted`);
    } catch (err) {
      console.error('housekeeping failed', err && err.message);
    }
    context.closeWithSuccess();
  } catch (err) {
    console.error('sync_users failed', err && err.message);
    context.closeWithFailure();
  }
};
