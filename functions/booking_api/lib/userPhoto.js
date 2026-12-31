// Profile photos for the avatars (GET /users/photo?email=…). Zoho has no documented "photo of user X"
// API, so the picture is read server-side from Zoho's photo file service by zuid (PHOTO_SOURCE_URL),
// first with the person's own connected Zoho account, then with the shared Catalyst Connection.
// Anything that is not a small raster image (a login page, a redirect, an error) means "no photo",
// and the app shows initials. Never throws: callers answer 404, never 500.
//
// Cache (per function instance): photos for a day, "no photo" for 15 minutes; one Zoho call per
// person at a time. Zoho's blank placeholder (the same bytes for several people) counts as no photo.
const crypto = require('crypto');
const userAuth = require('./zohoUserAuth');
const { esc, query } = require('./db');
const { isAllowedEmail } = require('./validate');

const PHOTO_TTL_MS = 24 * 3600 * 1000;
const NEGATIVE_TTL_MS = 15 * 60 * 1000;
const TIMEOUT_MS = 4000;
const MAX_BYTES = 512 * 1024;
const MAX_ENTRIES = 1000;
const PLACEHOLDER_AFTER = 3; // identical bytes for this many people = Zoho's blank avatar
const TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp']); // never SVG (scripts)

const enabled = () => String(process.env.PHOTOS_ENABLED || 'true').toLowerCase() !== 'false';
const template = () => process.env.PHOTO_SOURCE_URL || 'https://contacts.zoho.in/file?ID={zuid}&fs=thumb';
const connectionName = () => process.env.PHOTO_CONNECTION || process.env.ZOHO_CONNECTION || 'zoho_cliq';

const cache = new Map(); // email -> { until, photo: { type, body, hash } | null }
const inflight = new Map(); // email -> Promise
const seen = new Map(); // sha256 -> Set(zuid)
const placeholders = new Set();

const isPlaceholder = (hash) => placeholders.has(hash);

// Only https Zoho hosts, so a mistyped setting can never send a token elsewhere.
function sourceUrl(zuid) {
  let u;
  try { u = new URL(template().replace('{zuid}', encodeURIComponent(zuid))); } catch (e) { return null; }
  const zoho = /(^|\.)zoho\.(in|com|eu|com\.au|jp|com\.cn|sa|ca)$/.test(u.hostname);
  return u.protocol === 'https:' && zoho ? u.toString() : null;
}

function remember(email, photo) {
  if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value); // oldest first
  cache.set(email, { until: Date.now() + (photo ? PHOTO_TTL_MS : NEGATIVE_TTL_MS), photo });
}

// One GET with these credentials → { type, body } or null.
async function tryFetch(url, headers) {
  if (!headers || !headers.Authorization) return null;
  try {
    const res = await fetch(url, {
      headers: { Authorization: headers.Authorization, Accept: 'image/*' },
      redirect: 'manual', // a redirect is a sign-in page: treat as no photo, and keep the token here
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status !== 200) return null;
    const type = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!TYPES.has(type)) return null;
    if (Number(res.headers.get('content-length') || 0) > MAX_BYTES) return null;
    const body = Buffer.from(await res.arrayBuffer());
    if (!body.length || body.length > MAX_BYTES) return null;
    return { type: type === 'image/jpg' ? 'image/jpeg' : type, body };
  } catch (e) {
    return null; // timeout, network, abort
  }
}

function credentialSources(app, email) {
  const own = async () => { try { return await userAuth.accessFor(app, email); } catch (e) { return null; } };
  const shared = async () => {
    try { return await app.connections().getConnectionCredentials(connectionName()); } catch (e) { return null; }
  };
  return [own, shared];
}

async function load(app, email) {
  const [person] = await query(app, 'OrgUsers', `SELECT * FROM OrgUsers WHERE email = '${esc(email)}' AND is_active = true`);
  const zuid = String((person && person.zuid) || '').trim();
  if (!/^\d+$/.test(zuid)) return null;
  const url = sourceUrl(zuid);
  if (!url) return null;
  for (const source of credentialSources(app, email)) {
    const auth = await source();
    const photo = auth && await tryFetch(url, auth.headers);
    if (photo) {
      const hash = crypto.createHash('sha256').update(photo.body).digest('hex');
      const who = seen.get(hash) || new Set();
      who.add(zuid);
      seen.set(hash, who);
      if (who.size >= PLACEHOLDER_AFTER) placeholders.add(hash);
      return isPlaceholder(hash) ? null : { ...photo, hash };
    }
  }
  return null;
}

async function photoFor(app, rawEmail) {
  try {
    const email = String(rawEmail || '').trim().toLowerCase();
    if (!enabled() || !isAllowedEmail(email)) return null;
    const hit = cache.get(email);
    if (hit && hit.until > Date.now()) return hit.photo && !isPlaceholder(hit.photo.hash) ? hit.photo : null;
    if (!inflight.has(email)) {
      inflight.set(email, load(app, email)
        .catch(() => null)
        .then((photo) => { remember(email, photo); return photo; })
        .finally(() => inflight.delete(email)));
    }
    return await inflight.get(email);
  } catch (e) {
    return null;
  }
}

module.exports = {
  photoFor, isPlaceholder, PHOTO_TTL_MS, NEGATIVE_TTL_MS, NEGATIVE_MAX_AGE_S: NEGATIVE_TTL_MS / 1000,
};
