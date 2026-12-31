const crypto = require('crypto');

/**
 * Who is calling this MCP server — decided ONCE per HTTP request, before any tool runs.
 *
 * The caller must send, as HTTP headers on EVERY request:
 *   X-Bot-Key      shared secret (MCP_CLIENT_KEY if set, else BOT_API_KEY)
 *   X-Acting-User  email of the real person, set by the trusted client from a verified identity,
 *                  NOT by the model and NOT from conversation text
 *   X-Client       optional, logged only
 * Same header names as booking_api's own bot auth (functions/booking_api/lib/auth.js).
 *
 * Whoever holds the key chooses the acting user, so only trusted servers may have it. A client that
 * sends one fixed set of headers acts as one person; for many people use per-user OAuth
 * (docs/ai-agent.md).
 *
 * Identity is never a tool argument: none of the tool input schemas has an "acting user" /
 * "booked by" field, so the model cannot book, cancel or read as someone else.
 *
 * What is checked here: the key (constant time), the email's shape and company domain, and the
 * optional test allowlist. booking_api then checks again on every call that the person is an
 * ACTIVE org user (OrgUsers) and treats them as a normal, non-admin user.
 */
const EMAIL_RE = /^[^\s@'"\\]+@[^\s@'"\\]+\.[^\s@'"\\]+$/;

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

const header = (req, name) => {
  const v = req.headers[name];
  return String(Array.isArray(v) ? v[0] : v || '').trim();
};

const fail = (status, error) => ({ ok: false, status, error });

/** Returns { ok: true, caller: { email, client } } or { ok: false, status, error }. */
function authenticate(req, cfg) {
  const expected = cfg.MCP_CLIENT_KEY || cfg.BOT_API_KEY;
  // Fail closed: no key configured means nobody gets in (mirrors booking_api: empty key = bot access off).
  if (!expected || !cfg.BOT_API_KEY) return fail(503, 'MCP server is not configured (BOT_API_KEY missing)');

  const key = header(req, 'x-bot-key');
  if (!key || !safeEqual(key, expected)) return fail(401, 'Invalid or missing X-Bot-Key');

  const email = header(req, 'x-acting-user').toLowerCase();
  if (!email) return fail(401, 'Missing X-Acting-User');
  if (!EMAIL_RE.test(email) || !cfg.ALLOWED_DOMAINS.includes(email.split('@')[1])) {
    return fail(403, 'X-Acting-User must be a company account');
  }
  if (cfg.MCP_ALLOWED_USERS.length && !cfg.MCP_ALLOWED_USERS.includes(email)) {
    return fail(403, 'This assistant is not enabled for your account yet');
  }
  return { ok: true, caller: { email, client: header(req, 'x-client').slice(0, 40) || 'mcp-client' } };
}

module.exports = { authenticate, safeEqual };
