const num = (v, d) => (v === undefined || v === '' ? d : Number(v));
const list = (v, d) => String(v || d).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

// Read on every call (not cached at load) so tests and the Catalyst console can change env without a reload.
function load(env = process.env) {
  return {
    // Shared secret for calling booking_api as a bot (X-Bot-Key). Same value as booking_api's BOT_API_KEY.
    // Set in the Catalyst console; never commit it.
    BOT_API_KEY: env.BOT_API_KEY || '',
    // Optional separate secret that MCP *clients* must send to this server. Empty = the
    // client sends BOT_API_KEY. A separate key means a leak on the client side does not open booking_api directly.
    MCP_CLIENT_KEY: env.MCP_CLIENT_KEY || '',
    // Where booking_api lives, e.g. https://<app>.catalystserverless.in/server/booking_api. Required when
    // deployed; on localhost (catalyst serve) it is derived from the request.
    BOOKING_API_URL: String(env.BOOKING_API_URL || '').replace(/\/+$/, ''),
    // Company domains, same as booking_api. booking_api re-checks; this rejects junk before any tool runs.
    ALLOWED_DOMAINS: list(env.ALLOWED_DOMAINS, 'example.com'),
    // Test gating: comma list of emails. Empty = every active org user.
    MCP_ALLOWED_USERS: list(env.MCP_ALLOWED_USERS, ''),
    // Timeout for each booking_api call. Writes are never retried (a retry could double-book).
    UPSTREAM_TIMEOUT_MS: num(env.UPSTREAM_TIMEOUT_MS, 15000),
    MAX_BODY_BYTES: 100 * 1024,
  };
}

module.exports = { load };
