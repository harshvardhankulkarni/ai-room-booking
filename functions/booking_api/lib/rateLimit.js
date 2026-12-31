// Per-person request limit (per function instance; Catalyst may run several, so it is a guard
// against runaway scripts and loops, not an exact quota). Counted by signed-in email, else by address.
const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function rateLimit({
  limit, windowMs = 60000, writesOnly = false, now = Date.now,
}) {
  const counts = new Map(); // key -> { start, n }
  const forget = (t) => { for (const [k, v] of counts) if (t - v.start >= windowMs) counts.delete(k); };
  let lastSweep = 0;

  function middleware(req, res, next) {
    if (writesOnly && !WRITES.has(req.method)) return next();
    const t = now();
    if (t - lastSweep >= windowMs) { forget(t); lastSweep = t; }
    const key = (req.user && req.user.email) || req.ip || 'unknown';
    let c = counts.get(key);
    if (!c || t - c.start >= windowMs) { c = { start: t, n: 0 }; counts.set(key, c); }
    c.n += 1;
    if (c.n <= limit) return next();
    res.set('Retry-After', String(Math.max(1, Math.ceil((c.start + windowMs - t) / 1000))));
    return res.status(429).json({ code: 'RATE_LIMITED', error: 'Too many requests. Please wait a minute and try again.' });
  }
  middleware.size = () => counts.size;
  return middleware;
}

module.exports = { rateLimit };
