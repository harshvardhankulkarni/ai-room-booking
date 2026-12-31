const { esc, query, selectAll, table } = require('../lib/db');
const { isAllowedEmail } = require('../lib/validate');

const CACHE_MS = 5 * 60000;
let cache = { at: 0, users: [] };
const ensured = new Set();

// Make sure whoever signs in exists in OrgUsers, even before the nightly directory sync runs.
async function ensureOrgUser(app, user) {
  if (ensured.has(user.email) || !isAllowedEmail(user.email)) return;
  const existing = await query(app, 'OrgUsers', `SELECT ROWID FROM OrgUsers WHERE email = '${esc(user.email)}'`);
  if (!existing.length) {
    try {
      await table(app, 'OrgUsers').insertRow({
        zuid: user.zuid, email: user.email, full_name: user.name, is_active: true,
      });
    } catch (e) {
      console.warn('ensureOrgUser insert skipped:', e && e.message); // likely a concurrent insert
    }
    cache.at = 0;
  }
  ensured.add(user.email);
}

async function listActiveUsers(app) {
  if (Date.now() - cache.at < CACHE_MS) return cache.users;
  const rows = await selectAll(app, 'OrgUsers', 'is_active = true');
  cache = {
    at: Date.now(),
    users: rows.map((u) => ({
      email: String(u.email).toLowerCase(),
      name: u.full_name || u.email,
      department: u.department || '',
      designation: u.designation || '',
      zuid: u.zuid || '',
    })),
  };
  return cache.users;
}

async function searchUsers(app, q) {
  const users = await listActiveUsers(app);
  const needle = String(q || '').trim().toLowerCase();
  const hits = needle
    ? users.filter((u) => u.email.includes(needle) || u.name.toLowerCase().includes(needle))
    : users;
  return hits.slice(0, 50);
}

async function userMap(app) {
  return new Map((await listActiveUsers(app)).map((u) => [u.email, u]));
}

module.exports = { ensureOrgUser, listActiveUsers, searchUsers, userMap };
