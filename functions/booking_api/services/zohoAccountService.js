// "Connect my Zoho account": each person lets the app create their bookings' calendar events and
// Zoho Meetings as them. Anyone not connected keeps using the shared connection.
const z = require('../lib/zohoUserAuth');
const { badRequest } = require('../lib/errors');
const { audit } = require('../lib/audit');

const ACCOUNTS = () => process.env.ZOHO_ACCOUNTS_URL || 'https://accounts.zoho.in';

const status = (app, user) => z.status(app, user.email);

async function start(app, user, origin) {
  const cfg = await z.oauthConfig(app);
  if (!cfg.configured) throw badRequest('Connecting Zoho accounts is not set up yet. Ask an administrator (Admin → Zoho accounts).');
  return { url: z.authorizeUrl(cfg, origin, await z.signState(app, user.email)) };
}

async function revoke(token) {
  try {
    await fetch(`${ACCOUNTS()}/oauth/v2/token/revoke?${new URLSearchParams({ token })}`, { method: 'POST' });
  } catch (e) { /* best effort */ }
}

/** Zoho sends the person back here. Returns { ok, message } for the page to show. */
async function callback(app, user, query, origin) {
  if (query.error) return { ok: false, message: 'Zoho access was not granted, so nothing changed.' };
  if (!(await z.verifyState(app, query.state, user.email))) {
    return { ok: false, message: 'This connect link expired or belongs to someone else. Please try Connect again.' };
  }
  const cfg = await z.oauthConfig(app);
  const tok = await z.tokenCall({
    code: query.code, client_id: cfg.clientId, client_secret: cfg.clientSecret, redirect_uri: z.redirectUri(origin), grant_type: 'authorization_code',
  });
  if (!tok.access_token || !tok.refresh_token) return { ok: false, message: 'Zoho did not confirm the connection. Please try again.' };
  // The Zoho account must be the signed-in person's own account.
  let info = {};
  try {
    const r = await fetch(`${ACCOUNTS()}/oauth/user/info`, { headers: { Authorization: `Zoho-oauthtoken ${tok.access_token}` } });
    info = await r.json();
  } catch (e) { info = {}; }
  const email = String(info.Email || info.email || '').toLowerCase();
  if (email !== user.email) {
    await revoke(tok.refresh_token);
    return { ok: false, message: `Please connect your own Zoho account (${user.email}). The account you chose was ${email || 'not recognised'}.` };
  }
  await z.saveUserToken(app, { email, refreshToken: tok.refresh_token, zuid: info.ZUID || info.zuid || '' });
  await audit(app, user, 'ZOHO_CONNECTED', '', {});
  return { ok: true, message: 'connected' };
}

async function disconnect(app, user) {
  await z.disconnect(app, user.email);
  await audit(app, user, 'ZOHO_DISCONNECTED', '', {});
  return z.status(app, user.email);
}

module.exports = {
  status, start, callback, disconnect,
};
