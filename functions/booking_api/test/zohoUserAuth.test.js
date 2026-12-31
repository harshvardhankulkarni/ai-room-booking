// Per-person Zoho accounts: OAuth settings, encrypted refresh tokens, signed state, access tokens on demand.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeApp } = require('./fakeCatalyst');

const fresh = () => { delete require.cache[require.resolve('../lib/zohoUserAuth')]; return require('../lib/zohoUserAuth'); };
const rows = (app, t) => app.tables[t] || [];

function fakeZoho(t, handlers) {
  const calls = [];
  t.mock.method(global, 'fetch', async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method || 'GET', headers: init.headers || {} });
    const h = handlers.find(([re]) => re.test(u));
    const [status, body] = h ? h[1](u, init) : [404, {}];
    return { ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) };
  });
  return calls;
}

test('client id / secret are kept in Settings; the secret is never returned', async () => {
  const z = fresh();
  const app = createFakeApp();
  assert.equal((await z.oauthConfig(app)).configured, false);
  await z.saveOAuthClient(app, { client_id: ' 1000.ABC ', client_secret: 'shh' });
  const cfg = await z.oauthConfig(app);
  assert.deepEqual([cfg.configured, cfg.clientId, cfg.clientSecret], [true, '1000.ABC', 'shh']);
  const pub = await z.publicConfig(app, 'https://x.in');
  assert.deepEqual(pub, { configured: true, client_id: '1000.ABC', has_secret: true, redirect_uri: 'https://x.in/server/booking_api/oauth/zoho/callback' });
  await z.saveOAuthClient(app, { client_id: '1000.ABC' }); // id only: secret kept
  assert.equal((await z.oauthConfig(app)).clientSecret, 'shh');
});

test('state is signed, tied to one person and expires', async (t) => {
  const z = fresh();
  const app = createFakeApp();
  const s = await z.signState(app, 'ravi@example.com');
  assert.equal(await z.verifyState(app, s, 'ravi@example.com'), true);
  assert.equal(await z.verifyState(app, s, 'amit@example.com'), false, 'someone else cannot finish it');
  assert.equal(await z.verifyState(app, `${s}x`, 'ravi@example.com'), false, 'tampered');
  const later = Date.now() + 16 * 60000;
  t.mock.method(Date, 'now', () => later);
  assert.equal(await z.verifyState(app, s, 'ravi@example.com'), false, 'expired after 15 min');
});

test('refresh tokens are stored encrypted, and turned into access tokens when needed (cached)', async (t) => {
  const z = fresh();
  const app = createFakeApp();
  await z.saveOAuthClient(app, { client_id: 'cid', client_secret: 'sec' });
  await z.saveUserToken(app, { email: 'Ravi@example.com', refreshToken: '1000.refresh-secret', zuid: '42' });
  const [row] = rows(app, 'UserZohoTokens');
  assert.equal(row.user_email, 'ravi@example.com');
  assert.ok(!JSON.stringify(row).includes('refresh-secret'), 'not stored in plain text');
  const calls = fakeZoho(t, [[/\/oauth\/v2\/token\?/, () => [200, { access_token: 'AT1', expires_in: 3600 }]]]);
  const a1 = await z.accessFor(app, 'ravi@example.com');
  assert.deepEqual(a1.headers, { Authorization: 'Zoho-oauthtoken AT1' });
  assert.equal(a1.key, 'user:ravi@example.com');
  const refresh = calls[0].url;
  assert.match(refresh, /grant_type=refresh_token/);
  assert.match(refresh, /refresh_token=1000\.refresh-secret/);
  assert.match(refresh, /client_id=cid/);
  await z.accessFor(app, 'ravi@example.com');
  assert.equal(calls.length, 1, 'cached until it expires');
  assert.equal(await z.accessFor(app, 'nobody@example.com'), null);
});

test('a revoked refresh token marks the person disconnected and returns null (callers fall back)', async (t) => {
  const z = fresh();
  const app = createFakeApp();
  await z.saveOAuthClient(app, { client_id: 'cid', client_secret: 'sec' });
  await z.saveUserToken(app, { email: 'ravi@example.com', refreshToken: 'r', zuid: '42' });
  fakeZoho(t, [[/\/oauth\/v2\/token\?/, () => [200, { error: 'invalid_code' }]]]);
  assert.equal(await z.accessFor(app, 'ravi@example.com'), null);
  assert.equal((await z.status(app, 'ravi@example.com')).connected, false);
  assert.equal(rows(app, 'UserZohoTokens')[0].status, 'REVOKED');
});

test('the redirect address never carries the default :443 port (Zoho needs an exact match)', () => {
  const z = fresh();
  assert.equal(z.redirectUri('https://rb.catalystserverless.in:443'), 'https://rb.catalystserverless.in/server/booking_api/oauth/zoho/callback');
  assert.equal(z.redirectUri('https://rb.catalystserverless.in/'), 'https://rb.catalystserverless.in/server/booking_api/oauth/zoho/callback');
  assert.equal(z.redirectUri('http://localhost:3000'), 'http://localhost:3000/server/booking_api/oauth/zoho/callback');
});

test('connecting asks Zoho for the Cliq status permission; older connections are told to reconnect once', async () => {
  const z = fresh();
  const app = createFakeApp();
  await z.saveOAuthClient(app, { client_id: '1000.ABC', client_secret: 'shh' });
  for (const s of ['ZohoCliq.Profile.UPDATE', 'ZohoCliq.Profile.DELETE']) assert.ok(z.SCOPES.includes(s), s);
  assert.match(z.authorizeUrl({ clientId: '1000.ABC' }, 'https://x.in', 'state'), /ZohoCliq\.Profile\.UPDATE/);
  // Connected before the Cliq permission was added (no scope version saved).
  await app.datastore().table('UserZohoTokens').insertRow({ user_email: 'old@example.com', refresh_token: 'x', status: 'ACTIVE', connected_at: '2026-10-12 10:00:00' });
  assert.deepEqual([(await z.status(app, 'old@example.com')).connected, (await z.status(app, 'old@example.com')).needs_reconnect], [true, true]);
  await z.saveUserToken(app, { email: 'new@example.com', refreshToken: 'r', zuid: '7' });
  assert.equal((await z.status(app, 'new@example.com')).needs_reconnect, false);
});
