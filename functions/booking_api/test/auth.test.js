const test = require('node:test');
const assert = require('node:assert/strict');
const catalyst = require('zcatalyst-sdk-node');
const { createFakeApp } = require('./fakeCatalyst');

// Record which permission scope each Catalyst app was opened with.
function stubSdk(t, currentUser, data = createFakeApp()) {
  const opened = [];
  t.mock.method(catalyst, 'initialize', (req, opts = {}) => {
    const scope = opts.scope || 'user (default)';
    opened.push(scope);
    return {
      ...(scope === 'admin' ? data : {}),
      scope,
      userManagement: () => ({
        getCurrentUser: async () => {
          // Like Catalyst: the signed-in person is only known with their own credentials.
          if (scope === 'admin') throw new Error('no current user in admin scope');
          return currentUser;
        },
      }),
    };
  });
  return opened;
}

const req = () => ({ get: () => undefined, headers: {} });
const res = () => ({ code: 0, status(c) { this.code = c; return this; }, json() { return this; } });

test('a signed-in App User gets data access with app-level permissions, identity from their own session', async (t) => {
  stubSdk(t, { email_id: 'ravi@example.com', first_name: 'Ravi', last_name: 'Kumar', zuid: 9, role_details: { role_name: 'App User' } });
  delete require.cache[require.resolve('../lib/auth')];
  const { attachUser } = require('../lib/auth');
  const r = req();
  let nextCalled = false;
  await attachUser(r, res(), () => { nextCalled = true; });
  assert.ok(nextCalled, 'request continues');
  assert.equal(r.user.email, 'ravi@example.com');
  assert.equal(r.user.isAdmin, false, 'still a normal user for the app rules');
  assert.equal(r.catalyst.scope, 'admin', 'Data Store calls must not depend on App User table permissions');
});

test('without a session the request is refused with 401', async (t) => {
  stubSdk(t, null);
  delete require.cache[require.resolve('../lib/auth')];
  const { attachUser } = require('../lib/auth');
  const r = res();
  await attachUser(req(), r, () => assert.fail('must not continue'));
  assert.equal(r.code, 401);
});

// Cliq button presses reach the API with no browser session: only the bot key plus the person's email.
function stubNoSession(t, data) {
  t.mock.method(catalyst, 'initialize', (r, opts = {}) => {
    const hdrs = r.headers || {};
    if (!('x-zc-cookie' in hdrs)) throw new Error('missing user credentials'); // like the real SDK
    assert.equal(opts.scope, 'admin', 'session-less access must use app credentials');
    return data;
  });
}
const botReq = (key, email) => ({
  headers: {},
  get: (h) => ({ 'x-bot-key': key, 'x-acting-user': email, 'x-client': 'cliq-bot' })[h.toLowerCase()],
});

test('RoomBot button press with the right key acts as that person (never admin)', async (t) => {
  const data = createFakeApp();
  await data.datastore().table('Settings').insertRow({ setting_key: 'bot_api_key', value: 'k3y-from-settings' });
  await data.datastore().table('OrgUsers').insertRow({ email: 'ravi@example.com', full_name: 'Ravi Kumar', zuid: '9', is_active: true });
  stubNoSession(t, data);
  delete require.cache[require.resolve('../lib/auth')];
  const { attachUser } = require('../lib/auth');
  const r = botReq('k3y-from-settings', 'Ravi@example.com');
  let next = false;
  await attachUser(r, res(), () => { next = true; });
  assert.ok(next);
  assert.deepEqual([r.user.email, r.user.isAdmin, r.user.via], ['ravi@example.com', false, 'cliq-bot']);
});

test('a wrong bot key, or no key and no session, is refused', async (t) => {
  const data = createFakeApp();
  await data.datastore().table('Settings').insertRow({ setting_key: 'bot_api_key', value: 'k3y-from-settings' });
  await data.datastore().table('OrgUsers').insertRow({ email: 'ravi@example.com', full_name: 'Ravi', is_active: true });
  stubNoSession(t, data);
  delete require.cache[require.resolve('../lib/auth')];
  const { attachUser } = require('../lib/auth');
  for (const r of [botReq('wrong', 'ravi@example.com'), botReq(undefined, 'ravi@example.com')]) {
    const out = res();
    await attachUser(r, out, () => assert.fail('must not continue'));
    assert.equal(out.code, 401);
  }
});

// Zia Agent Studio tools: no session, no bot key, only the chatting person's own Zoho access token.
function fakeZohoInfo(t, reply) {
  const calls = [];
  t.mock.method(global, 'fetch', async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const r = await reply(String(url), init);
    if (r instanceof Error) throw r;
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.body };
  });
  return calls;
}
const oauthReq = (authorization, extra = {}) => ({
  headers: {},
  get: (h) => ({ authorization, ...extra })[h.toLowerCase()],
});
const loadAuth = () => {
  delete require.cache[require.resolve('../lib/auth')];
  return require('../lib/auth');
};

test('Zia OAuth: the identity is whoever Zoho says owns the token, never admin', async (t) => {
  const data = createFakeApp();
  await data.datastore().table('OrgUsers').insertRow({ email: 'ravi@example.com', is_active: true });
  stubNoSession(t, data);
  const calls = fakeZohoInfo(t, () => ({ status: 200, body: { Email: 'Ravi@example.com', ZUID: 9001, Display_Name: 'Ravi Kumar', First_Name: 'Ravi' } }));
  const { attachUser } = loadAuth();
  const r = oauthReq('Zoho-oauthtoken 1000.abc.def', { 'x-acting-user': 'boss@example.com' });
  let next = false;
  await attachUser(r, res(), () => { next = true; });
  assert.ok(next);
  assert.deepEqual(r.user, {
    email: 'ravi@example.com', name: 'Ravi Kumar', zuid: '9001', isAdmin: false, via: 'zia-oauth',
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://accounts.zoho.in/oauth/user/info');
  assert.equal(calls[0].init.headers.Authorization, 'Zoho-oauthtoken 1000.abc.def');
  assert.ok(calls[0].init.signal, 'the Zoho call has a timeout');
});

test('Zia OAuth: ZOHO_ACCOUNTS_URL changes where the token is checked', async (t) => {
  const keep = process.env.ZOHO_ACCOUNTS_URL;
  t.after(() => { if (keep === undefined) delete process.env.ZOHO_ACCOUNTS_URL; else process.env.ZOHO_ACCOUNTS_URL = keep; });
  process.env.ZOHO_ACCOUNTS_URL = 'https://accounts.zoho.com';
  const data = createFakeApp();
  await data.datastore().table('OrgUsers').insertRow({ email: 'ravi@example.com', is_active: true });
  const calls = fakeZohoInfo(t, () => ({ status: 200, body: { Email: 'ravi@example.com' } }));
  const { oauthUser } = loadAuth();
  const u = await oauthUser({ ...oauthReq('Zoho-oauthtoken tok'), catalyst: data });
  assert.equal(u.email, 'ravi@example.com');
  assert.equal(calls[0].url, 'https://accounts.zoho.com/oauth/user/info');
});

test('Zia OAuth: an invalid or expired token, a Zoho error, or a network failure is a clean 401', async (t) => {
  const cases = [
    { status: 401, body: { error: 'invalid_oauthtoken' } },
    { status: 500, body: {} },
    { status: 200, body: {} },
    new Error('network down'),
  ];
  for (const c of cases) {
    t.mock.restoreAll();
    stubNoSession(t, createFakeApp());
    fakeZohoInfo(t, () => c);
    const { attachUser } = loadAuth();
    const out = res();
    await attachUser(oauthReq('Zoho-oauthtoken expired'), out, () => assert.fail('must not continue'));
    assert.equal(out.code, 401, JSON.stringify(c.status || c.message));
  }
});

test('Zia OAuth: other Authorization schemes are ignored and Zoho is never called', async (t) => {
  stubNoSession(t, createFakeApp());
  const calls = fakeZohoInfo(t, () => ({ status: 200, body: { Email: 'ravi@example.com' } }));
  const { attachUser } = loadAuth();
  for (const h of ['Bearer abc', 'Zoho-oauthtoken', 'Basic cmF2aQ==', undefined]) {
    const out = res();
    await attachUser(oauthReq(h), out, () => assert.fail('must not continue'));
    assert.equal(out.code, 401);
  }
  assert.equal(calls.length, 0);
});

test('Zia OAuth: an outside (non-company) Zoho account is refused', async (t) => {
  // Same shape as the bot-key path: an unknown email never matches an OrgUsers row, so this is a
  // generic 401, not the nicer domain-specific 403 — consistent with how RoomBot already behaves.
  stubNoSession(t, createFakeApp());
  fakeZohoInfo(t, () => ({ status: 200, body: { Email: 'someone@gmail.com', ZUID: 3 } }));
  const { attachUser } = loadAuth();
  const out = res();
  await attachUser(oauthReq('Zoho-oauthtoken tok'), out, () => assert.fail('must not continue'));
  assert.equal(out.code, 401);
});

test('Zia OAuth never overrides a browser session or the bot key', async (t) => {
  const calls = fakeZohoInfo(t, () => ({ status: 200, body: { Email: 'other@example.com' } }));
  // A signed-in browser user stays themselves.
  stubSdk(t, { email_id: 'ravi@example.com', first_name: 'Ravi', zuid: 9, role_details: { role_name: 'App User' } });
  let { attachUser } = loadAuth();
  const web = oauthReq('Zoho-oauthtoken tok');
  await attachUser(web, res(), () => {});
  assert.deepEqual([web.user.email, web.user.via], ['ravi@example.com', 'web']);
  assert.equal(calls.length, 0);
  // A wrong bot key is refused even with a valid Zoho token alongside it.
  t.mock.restoreAll();
  const calls2 = fakeZohoInfo(t, () => ({ status: 200, body: { Email: 'other@example.com' } }));
  const data = createFakeApp();
  await data.datastore().table('Settings').insertRow({ setting_key: 'bot_api_key', value: 'k3y' });
  stubNoSession(t, data);
  ({ attachUser } = loadAuth());
  const out = res();
  await attachUser(oauthReq('Zoho-oauthtoken tok', { 'x-bot-key': 'wrong', 'x-acting-user': 'other@example.com' }), out, () => assert.fail('must not continue'));
  assert.equal(out.code, 401);
  assert.equal(calls2.length, 0);
});

test('someone signed in with an outside account (e.g. a personal Zoho login) is refused, whatever the sign-up route', async (t) => {
  stubSdk(t, { email_id: 'someone@gmail.com', first_name: 'Some', last_name: 'One', zuid: 3, role_details: { role_name: 'App User' } });
  delete require.cache[require.resolve('../lib/auth')];
  const { attachUser } = require('../lib/auth');
  const r = req();
  const out = res();
  let nextCalled = false;
  await attachUser(r, out, () => { nextCalled = true; });
  assert.equal(nextCalled, false);
  assert.equal(out.code, 403);
});

test('someone who left is refused in the browser too, even while their login still works', async (t) => {
  const data = createFakeApp();
  await data.datastore().table('OrgUsers').insertRow({ email: 'left@example.com', full_name: 'Left', zuid: '7', is_active: false });
  stubSdk(t, { email_id: 'left@example.com', first_name: 'Left', zuid: 7, role_details: { role_name: 'App Administrator' } }, data);
  const { attachUser } = loadAuth();
  const out = res();
  await attachUser(req(), out, () => assert.fail('must not continue'));
  assert.equal(out.code, 403);
});
