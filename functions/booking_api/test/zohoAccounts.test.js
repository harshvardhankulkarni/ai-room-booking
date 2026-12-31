// "Connect my Zoho account": start → Zoho consent → callback (same person, verified email) → disconnect.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeApp } = require('./fakeCatalyst');

const ORIGIN = 'https://rb.example.in';
const ravi = { email: 'ravi@example.com', name: 'Ravi', isAdmin: false };
const load = () => {
  for (const m of ['../lib/zohoUserAuth', '../services/zohoAccountService']) delete require.cache[require.resolve(m)];
  return { svc: require('../services/zohoAccountService'), z: require('../lib/zohoUserAuth') };
};
function fakeZoho(t, { email = 'ravi@example.com', token = { access_token: 'AT', refresh_token: 'RT', expires_in: 3600 } } = {}) {
  const calls = [];
  t.mock.method(global, 'fetch', async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method || 'GET', headers: init.headers || {} });
    let body = {};
    if (/\/oauth\/v2\/token\/revoke/.test(u)) body = { status: 'success' };
    else if (/\/oauth\/v2\/token\?/.test(u)) body = token;
    else if (/\/oauth\/user\/info/.test(u)) body = { Email: email, ZUID: 777, Display_Name: 'Ravi' };
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
  });
  return calls;
}

test('before the admin registers the Zoho client, connecting is explained, not broken', async () => {
  const { svc } = load();
  const app = createFakeApp();
  assert.deepEqual(await svc.status(app, ravi), { available: false, connected: false, connected_at: '', needs_reconnect: false });
  await assert.rejects(svc.start(app, ravi, ORIGIN), { status: 400, message: /administrator/ });
});

test('connect: Zoho consent URL for this person; callback saves their account; status shows connected', async (t) => {
  const { svc, z } = load();
  const app = createFakeApp();
  await z.saveOAuthClient(app, { client_id: 'cid', client_secret: 'sec' });
  const { url } = await svc.start(app, ravi, ORIGIN);
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, 'https://accounts.zoho.in/oauth/v2/auth');
  assert.equal(u.searchParams.get('client_id'), 'cid');
  assert.equal(u.searchParams.get('access_type'), 'offline');
  assert.equal(u.searchParams.get('redirect_uri'), `${ORIGIN}/server/booking_api/oauth/zoho/callback`);
  assert.match(u.searchParams.get('scope'), /ZohoCalendar\.event\.ALL/);
  assert.match(u.searchParams.get('scope'), /ZohoMeeting\.meeting\.ALL/);
  const calls = fakeZoho(t);
  const out = await svc.callback(app, ravi, { code: 'c1', state: u.searchParams.get('state') }, ORIGIN);
  assert.deepEqual(out, { ok: true, message: 'connected' });
  assert.match(calls[0].url, /grant_type=authorization_code/);
  assert.match(calls[0].url, /code=c1/);
  assert.equal(calls[1].headers.Authorization, 'Zoho-oauthtoken AT');
  const s = await svc.status(app, ravi);
  assert.deepEqual([s.available, s.connected], [true, true]);
  assert.equal(app.tables.UserZohoTokens[0].zuid, '777');
});

test('a different Zoho account than the signed-in person is refused and its token revoked', async (t) => {
  const { svc, z } = load();
  const app = createFakeApp();
  await z.saveOAuthClient(app, { client_id: 'cid', client_secret: 'sec' });
  const state = new URL((await svc.start(app, ravi, ORIGIN)).url).searchParams.get('state');
  const calls = fakeZoho(t, { email: 'someone.else@example.com' });
  const out = await svc.callback(app, ravi, { code: 'c1', state }, ORIGIN);
  assert.equal(out.ok, false);
  assert.match(out.message, /ravi@example\.com/);
  assert.ok(calls.some((c) => /token\/revoke/.test(c.url)));
  assert.equal((await svc.status(app, ravi)).connected, false);
});

test('a callback with a bad state, a refusal, or a failed code exchange stores nothing', async (t) => {
  const { svc, z } = load();
  const app = createFakeApp();
  await z.saveOAuthClient(app, { client_id: 'cid', client_secret: 'sec' });
  fakeZoho(t, { token: { error: 'invalid_code' } });
  assert.equal((await svc.callback(app, ravi, { code: 'c', state: 'forged.state' }, ORIGIN)).ok, false);
  assert.equal((await svc.callback(app, ravi, { error: 'access_denied' }, ORIGIN)).ok, false);
  const state = new URL((await svc.start(app, ravi, ORIGIN)).url).searchParams.get('state');
  const bad = await svc.callback(app, ravi, { code: 'c', state }, ORIGIN);
  assert.equal(bad.ok, false);
  assert.equal((app.tables.UserZohoTokens || []).length, 0);
});

test('disconnect revokes at Zoho and forgets the account', async (t) => {
  const { svc, z } = load();
  const app = createFakeApp();
  await z.saveOAuthClient(app, { client_id: 'cid', client_secret: 'sec' });
  await z.saveUserToken(app, { email: ravi.email, refreshToken: 'RT', zuid: '7' });
  const calls = fakeZoho(t);
  await svc.disconnect(app, ravi);
  assert.ok(calls.some((c) => /token\/revoke\?token=RT/.test(c.url)));
  assert.equal((await svc.status(app, ravi)).connected, false);
});
