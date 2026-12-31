const crypto = require('crypto');
const catalyst = require('zcatalyst-sdk-node');
const cfg = require('./config');
const { forbidden } = require('./errors');
const { esc, query } = require('./db');
const { isAllowedEmail } = require('./validate');
const { dataBackend } = require('./nosqlStore');

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/**
 * Three kinds of callers use the same API and the same rules:
 *  - people in the browser, signed in through Catalyst Authentication;
 *  - trusted integrations (Zoho Cliq bot, MCP server) sending X-Bot-Key and X-Acting-User
 *    (the email of the person chatting with the bot). They act as that person, never as admin;
 *  - the Zia Agent Studio Cliq agent, sending the person's own Zoho access token (see oauthUser).
 */
// The bot key lives in Settings (setting_key 'bot_api_key') so deploys never wipe it; BOT_API_KEY overrides.
async function botKey(app) {
  if (cfg.BOT_API_KEY) return cfg.BOT_API_KEY;
  const [row] = await query(app, 'Settings', "SELECT value FROM Settings WHERE setting_key = 'bot_api_key'");
  return row && row.value ? String(row.value) : '';
}

async function botUser(req) {
  const key = req.get('x-bot-key');
  if (!key) return undefined;
  const expected = await botKey(req.catalyst);
  if (!expected || !safeEqual(key, expected)) return null;
  const email = String(req.get('x-acting-user') || '').trim().toLowerCase();
  if (!email) return null;
  const [u] = await query(req.catalyst, 'OrgUsers', `SELECT * FROM OrgUsers WHERE email = '${esc(email)}' AND is_active = true`);
  if (!u) return null;
  return {
    email, name: u.full_name || email, zuid: String(u.zuid || ''), isAdmin: false, via: String(req.get('x-client') || 'bot'),
  };
}

const ACCOUNTS = () => process.env.ZOHO_ACCOUNTS_URL || 'https://accounts.zoho.in';
const OAUTH_TIMEOUT_MS = 5000;

const zohoToken = (req) => {
  const m = /^Zoho-oauthtoken\s+(\S+)$/i.exec(String(req.get('authorization') || '').trim());
  return m ? m[1] : '';
};

// Zia Agent Studio tools send the chatting person's own Zoho access token. Their identity is
// whatever Zoho says the token belongs to, never anything the caller states. Never admin.
async function oauthUser(req) {
  const token = zohoToken(req);
  if (!token) return null;
  try {
    const r = await fetch(`${ACCOUNTS()}/oauth/user/info`, {
      headers: { Authorization: `Zoho-oauthtoken ${token}` }, signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
    });
    if (!r.ok) return null;
    const info = await r.json();
    const email = String(info.Email || info.email || '').trim().toLowerCase();
    if (!email) return null;
    // Same standing requirement as the bot-key path: a deactivated employee loses access here too,
    // not just through the Cliq form bot.
    const [u] = await query(req.catalyst, 'OrgUsers', `SELECT * FROM OrgUsers WHERE email = '${esc(email)}' AND is_active = true`);
    if (!u) return null;
    return {
      email,
      name: u.full_name || String(info.Display_Name || [info.First_Name, info.Last_Name].filter(Boolean).join(' ') || email),
      zuid: String(u.zuid || info.ZUID || info.zuid || ''),
      isAdmin: false,
      via: 'zia-oauth',
    };
  } catch (e) {
    return null;
  }
}

const isStorageProblem = (e) => ['STORE_UNAVAILABLE', 'FREE_USAGE_LIMIT_REACHED'].includes(e && e.code) || /free tier allowance/i.test(String(e && e.message));

function dataApp(req) {
  try {
    return catalyst.initialize(req, { scope: 'admin' });
  } catch (e) {
    // A RoomBot button press has no browser session; the SDK still needs a (blank) user
    // credential to start. Only bot-key or Zoho-token requests get this; botUser / oauthUser then check them.
    if (!req.get('x-bot-key') && !zohoToken(req)) throw e;
    return catalyst.initialize({ headers: { ...req.headers, 'x-zc-cookie': '' } }, { scope: 'admin' });
  }
}

// A Catalyst login can outlive the job. No row yet is fine: that is a first sign-in before the nightly sync.
async function hasLeft(app, email) {
  const rows = await query(app, 'OrgUsers', `SELECT is_active FROM OrgUsers WHERE email = '${esc(email)}'`);
  return rows.length > 0 && !rows.some((r) => String(r.is_active) === 'true');
}

async function attachUser(req, res, next) {
  let user;
  let left = false;
  try {
    // Data Store work runs with the app's own (admin) permissions: App Users have no table write
    // access, and every rule about who may do what is enforced here in the API, not by table ACLs.
    req.catalyst = dataBackend(dataApp(req)); // NoSQL by default; DATA_BACKEND=datastore switches back
    user = await botUser(req);
    if (user === undefined) {
      try {
        // Who is calling is read from their own session.
        const u = await catalyst.initialize(req).userManagement().getCurrentUser();
        user = u && u.email_id ? {
          email: u.email_id.toLowerCase(),
          name: [u.first_name, u.last_name].filter(Boolean).join(' ') || u.email_id,
          zuid: String(u.zuid || u.user_id || ''),
          isAdmin: Boolean(u.role_details && u.role_details.role_name === cfg.ADMIN_ROLE),
          via: 'web',
        } : null;
      } catch (e) {
        if (isStorageProblem(e) || !zohoToken(req)) throw e;
        user = null;
      }
      if (user) left = await hasLeft(req.catalyst, user.email);
      else if (zohoToken(req)) user = await oauthUser(req);
    }
  } catch (e) {
    // Storage trouble is reported as such (503), not as "Not signed in".
    if (isStorageProblem(e)) return next(e);
    console.error('attachUser: unrecognized error, treated as not-signed-in:', e && (e.stack || e.message || e));
    return res.status(401).json({ error: 'Not signed in' });
  }
  if (!user) return res.status(401).json({ error: 'Not signed in' });
  // Only company accounts, however the account was created (email sign-up, Zoho sign-in, invite).
  if (!isAllowedEmail(user.email)) {
    return res.status(403).json({ error: `Only ${cfg.ALLOWED_DOMAINS.map((d) => `@${d}`).join(', ')} accounts can use Room Booking.`, code: 'NOT_COMPANY_ACCOUNT' });
  }
  if (left) return res.status(403).json({ error: 'This account is no longer active.', code: 'ACCOUNT_INACTIVE' });
  req.user = user;
  return next();
}

function requireAdmin(req, res, next) {
  if (!req.user.isAdmin) return next(forbidden('Administrator access required'));
  return next();
}

module.exports = {
  attachUser, requireAdmin, safeEqual, oauthUser,
};
