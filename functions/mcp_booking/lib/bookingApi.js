/**
 * Thin client for booking_api, bound to ONE authenticated caller. Every rule (slot lock, limits,
 * who may cancel what) stays in booking_api; this only forwards.
 *
 * The acting user comes from the closure (set by lib/auth.js from the request headers), never from
 * tool arguments.
 */
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

/** booking_api's base URL: configured, or derived on localhost for `catalyst serve`. Never from an arbitrary Host. */
function resolveBaseUrl(cfg, req) {
  if (cfg.BOOKING_API_URL) return cfg.BOOKING_API_URL;
  // Deriving from a public Host header would let a caller redirect our bot key to their own server.
  const host = String(req.headers.host || '');
  return LOCAL_HOST.test(host) ? `http://${host}/server/booking_api` : '';
}

function bookingApi({
  baseUrl, botKey, actingUser, requestId, timeoutMs = 15000, fetchImpl = fetch,
}) {
  async function call(method, path, { query, body } = {}) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query || {})) {
      if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
    }
    const url = `${baseUrl}${path}${qs.toString() ? `?${qs}` : ''}`;
    const headers = {
      'X-Bot-Key': botKey,
      'X-Acting-User': actingUser,
      'X-Client': 'mcp',
      'X-Request-Id': requestId,
      Accept: 'application/json',
    };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let res;
    try {
      res = await fetchImpl(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
        redirect: 'error', // never follow a redirect with the bot key attached
      });
    } catch (err) {
      const timedOut = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
      return {
        status: timedOut ? 504 : 502,
        data: { error: timedOut ? 'The booking service took too long to answer' : 'The booking service could not be reached' },
      };
    }
    const text = await res.text();
    let data;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { error: `Unexpected response from the booking service (HTTP ${res.status})` };
    }
    return { status: res.status, data };
  }

  return {
    get: (path, query) => call('GET', path, { query }),
    post: (path, body) => call('POST', path, { body: body || {} }),
    patch: (path, body) => call('PATCH', path, { body: body || {} }),
    del: (path, query) => call('DELETE', path, { query }),
  };
}

module.exports = { bookingApi, resolveBaseUrl };
