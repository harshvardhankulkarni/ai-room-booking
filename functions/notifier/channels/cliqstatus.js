const { zohoFetch } = require('../zoho');
const userAuth = require('../zohoUserAuth');

// "In a meeting" in Zoho Cliq. A Cliq transient status sits on top of the person's own status and
// clears itself at `expiry` (an absolute time in ms), so their usual status comes back by itself.
// It can only be set by the person, so it uses their own connected Zoho account (Cliq Profile
// UPDATE/DELETE scopes); people who haven't connected (or reconnected) are skipped.
const enabled = () => process.env.CLIQ_STATUS_ENABLED !== 'false';
const url = () => `${process.env.CLIQ_API || 'https://cliq.zoho.in/api/v2'}/statuses/ephemeral`;

async function own(app, email) {
  try { return await userAuth.accessFor(app, email); } catch (e) { return null; }
}

async function set(app, email, message, expiry) {
  const auth = await own(app, email);
  if (!auth) return false;
  await zohoFetch(app, url(), { method: 'PUT', auth, body: JSON.stringify({ code: 'busy', message, expiry }) });
  return true;
}

async function clear(app, email) {
  const auth = await own(app, email);
  if (!auth) return false;
  await zohoFetch(app, url(), { method: 'DELETE', auth });
  return true;
}

module.exports = { enabled, set, clear };
