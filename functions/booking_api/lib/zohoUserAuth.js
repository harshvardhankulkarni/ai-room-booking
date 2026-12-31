// Each person's own Zoho account (Zoho OAuth "server-based" client registered by the admin).
// Used so a booking's calendar event and Zoho Meeting are created by the organizer themselves.
// The same file is copied into notifier/ (a test checks the copies match).
//
// Storage: Settings rows zoho_oauth_client_id / zoho_oauth_client_secret / zoho_token_key, and one
// UserZohoTokens row per person (refresh token AES-256-GCM encrypted with zoho_token_key).
const crypto = require('crypto');

const ACCOUNTS = () => process.env.ZOHO_ACCOUNTS_URL || 'https://accounts.zoho.in';
const SCOPES = [
  'AaaServer.profile.Read',
  'ZohoCalendar.calendar.READ', 'ZohoCalendar.event.ALL',
  'ZohoMeeting.meeting.ALL', 'ZohoMeeting.user.READ', 'ZohoMeeting.manageOrg.READ',
  'ZohoCliq.Profile.UPDATE', 'ZohoCliq.Profile.DELETE', // "In a meeting" Cliq status
];
// Raised whenever SCOPES grows: connections saved with an older version are asked to reconnect once.
const SCOPE_VERSION = 2;
const CALLBACK_PATH = '/server/booking_api/oauth/zoho/callback';
const STATE_MINUTES = 15;

const esc = (s) => String(s).replace(/'/g, "''");
const select = async (app, sql, t) => (await app.zcql().executeZCQLQuery(sql)).map((r) => r[t]);

async function getSetting(app, k) {
  const [row] = await select(app, `SELECT * FROM Settings WHERE setting_key = '${esc(k)}'`, 'Settings');
  return row ? String(row.value || '') : '';
}
async function setSetting(app, k, value) {
  const [row] = await select(app, `SELECT * FROM Settings WHERE setting_key = '${esc(k)}'`, 'Settings');
  if (row) await app.datastore().table('Settings').updateRow({ ROWID: row.ROWID, value: String(value) });
  else await app.datastore().table('Settings').insertRow({ setting_key: k, value: String(value) });
}

// Encryption / signing key: generated once and kept in Settings.
async function secretKey(app) {
  let k = await getSetting(app, 'zoho_token_key');
  if (!k) {
    try {
      await app.datastore().table('Settings').insertRow({ setting_key: 'zoho_token_key', value: crypto.randomBytes(32).toString('base64') });
    } catch (e) { /* another instance created it first */ }
    k = await getSetting(app, 'zoho_token_key');
  }
  return Buffer.from(k, 'base64');
}

function encrypt(key, text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), body].map((b) => b.toString('base64')).join('.');
}
function decrypt(key, packed) {
  const [iv, tag, body] = String(packed).split('.').map((s) => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(body), d.final()]).toString('utf8');
}

async function oauthConfig(app) {
  const [clientId, clientSecret] = await Promise.all([getSetting(app, 'zoho_oauth_client_id'), getSetting(app, 'zoho_oauth_client_secret')]);
  return { configured: Boolean(clientId && clientSecret), clientId, clientSecret };
}
async function saveOAuthClient(app, { client_id: id, client_secret: secret }) {
  if (id !== undefined) await setSetting(app, 'zoho_oauth_client_id', String(id).trim());
  if (secret) await setSetting(app, 'zoho_oauth_client_secret', String(secret).trim());
}
// Zoho compares the redirect address exactly, so drop a trailing slash and the default :443 port.
const redirectUri = (origin) => `${String(origin).replace(/\/+$/, '').replace(/^(https:\/\/[^/:]+):443$/, '$1')}${CALLBACK_PATH}`;
async function publicConfig(app, origin) {
  const c = await oauthConfig(app);
  return {
    configured: c.configured, client_id: c.clientId, has_secret: Boolean(c.clientSecret), redirect_uri: redirectUri(origin),
  };
}

// state = email|expiry|random, HMAC-signed: only the person who started can finish, within 15 minutes.
const b64 = (s) => Buffer.from(s).toString('base64url');
async function signState(app, email) {
  const body = b64(`${String(email).toLowerCase()}|${Date.now() + STATE_MINUTES * 60000}|${crypto.randomBytes(8).toString('hex')}`);
  const mac = crypto.createHmac('sha256', await secretKey(app)).update(body).digest('base64url');
  return `${body}.${mac}`;
}
async function verifyState(app, state, email) {
  const [body, mac] = String(state || '').split('.');
  if (!body || !mac) return false;
  const want = crypto.createHmac('sha256', await secretKey(app)).update(body).digest('base64url');
  if (want.length !== mac.length || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(mac))) return false;
  const [who, exp] = Buffer.from(body, 'base64url').toString('utf8').split('|');
  return who === String(email).toLowerCase() && Number(exp) > Date.now();
}

function authorizeUrl(cfg, origin, state) {
  const q = new URLSearchParams({
    response_type: 'code', client_id: cfg.clientId, scope: SCOPES.join(','), redirect_uri: redirectUri(origin),
    access_type: 'offline', prompt: 'consent', state,
  });
  return `${ACCOUNTS()}/oauth/v2/auth?${q}`;
}

async function tokenCall(params) {
  const res = await fetch(`${ACCOUNTS()}/oauth/v2/token?${new URLSearchParams(params)}`, { method: 'POST' });
  const body = await res.json().catch(() => ({}));
  return body;
}

async function rowOf(app, email) {
  const [row] = await select(app, `SELECT * FROM UserZohoTokens WHERE user_email = '${esc(String(email).toLowerCase())}'`, 'UserZohoTokens');
  return row || null;
}

async function saveUserToken(app, { email, refreshToken, zuid = '' }) {
  const e = String(email).toLowerCase();
  const data = {
    user_email: e, refresh_token: encrypt(await secretKey(app), refreshToken), zuid: String(zuid || ''), status: 'ACTIVE', scope_version: SCOPE_VERSION,
    connected_at: new Date(Date.now() + 330 * 60000).toISOString().slice(0, 19).replace('T', ' '),
  };
  const row = await rowOf(app, e);
  if (row) await app.datastore().table('UserZohoTokens').updateRow({ ROWID: row.ROWID, ...data });
  else await app.datastore().table('UserZohoTokens').insertRow(data);
  cache.delete(e);
}

async function status(app, email) {
  const [cfg, row] = await Promise.all([oauthConfig(app), rowOf(app, email)]);
  return {
    available: cfg.configured,
    connected: Boolean(row && row.status === 'ACTIVE'),
    connected_at: row && row.status === 'ACTIVE' ? row.connected_at : '',
    // Connected before newer permissions (e.g. Cliq status) were added.
    needs_reconnect: Boolean(row && row.status === 'ACTIVE' && Number(row.scope_version || 1) < SCOPE_VERSION),
  };
}

// Access tokens live ~1 hour; keep them per function instance.
const cache = new Map();
async function accessFor(app, email) {
  const e = String(email || '').toLowerCase();
  const hit = cache.get(e);
  if (hit && hit.until > Date.now()) return hit.auth;
  const row = await rowOf(app, e);
  if (!row || row.status !== 'ACTIVE') return null;
  const cfg = await oauthConfig(app);
  if (!cfg.configured) return null;
  let refresh;
  try { refresh = decrypt(await secretKey(app), row.refresh_token); } catch (err) { return null; }
  const body = await tokenCall({
    refresh_token: refresh, client_id: cfg.clientId, client_secret: cfg.clientSecret, grant_type: 'refresh_token',
  });
  if (!body.access_token) {
    // invalid_code / invalid_client etc.: the person revoked access (or the client changed).
    if (body.error) await app.datastore().table('UserZohoTokens').updateRow({ ROWID: row.ROWID, status: 'REVOKED' });
    return null;
  }
  const auth = { key: `user:${e}`, email: e, zuid: String(row.zuid || ''), headers: { Authorization: `Zoho-oauthtoken ${body.access_token}` } };
  cache.set(e, { auth, until: Date.now() + (Number(body.expires_in || 3600) - 120) * 1000 });
  return auth;
}

async function disconnect(app, email) {
  const e = String(email).toLowerCase();
  const row = await rowOf(app, e);
  if (!row) return;
  try {
    const refresh = decrypt(await secretKey(app), row.refresh_token);
    await fetch(`${ACCOUNTS()}/oauth/v2/token/revoke?${new URLSearchParams({ token: refresh })}`, { method: 'POST' });
  } catch (err) { /* already invalid: nothing to revoke */ }
  await app.datastore().table('UserZohoTokens').deleteRow(row.ROWID);
  cache.delete(e);
}

module.exports = {
  SCOPES, SCOPE_VERSION, CALLBACK_PATH, oauthConfig, saveOAuthClient, publicConfig, redirectUri, signState, verifyState, authorizeUrl,
  tokenCall, saveUserToken, status, accessFor, disconnect, encrypt, decrypt, secretKey,
};
