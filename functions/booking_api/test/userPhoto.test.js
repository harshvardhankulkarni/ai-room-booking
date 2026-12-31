// Profile photos: GET /users/photo?email=… fetches the person's Zoho photo server-side (shared Catalyst
// Connection, or their own connected Zoho account), caches it, and answers 404 whenever there is none.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const catalyst = require('zcatalyst-sdk-node');
const { createFakeApp } = require('./fakeCatalyst');

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const load = () => {
  delete require.cache[require.resolve('../lib/userPhoto')];
  return require('../lib/userPhoto');
};

async function appWithPeople() {
  const app = createFakeApp();
  const t = app.datastore().table('OrgUsers');
  await t.insertRow({ email: 'ravi@example.com', full_name: 'Ravi Kumar', zuid: '9001', is_active: true });
  await t.insertRow({ email: 'bina@example.com', full_name: 'Bina B', zuid: '9002', is_active: true });
  await t.insertRow({ email: 'cara@example.com', full_name: 'Cara C', zuid: '9003', is_active: true });
  await t.insertRow({ email: 'gone@example.com', full_name: 'Gone', zuid: '9009', is_active: false });
  await t.insertRow({ email: 'nozuid@example.com', full_name: 'No Zuid', zuid: '', is_active: true });
  const used = [];
  app.connections = () => ({
    getConnectionCredentials: async (name) => { used.push(name); return { headers: { Authorization: 'Zoho-oauthtoken SHARED' } }; },
  });
  app.usedConnections = used;
  return app;
}

// Zoho stand-in. reply(url, init) → { status, type, body }.
function fakeZoho(t, reply) {
  const calls = [];
  const real = global.fetch;
  t.mock.method(global, 'fetch', async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith('http://127.0.0.1')) return real(url, init); // the test's own HTTP calls
    calls.push({ url: u, init });
    const r = await reply(u, init);
    if (r instanceof Error) throw r;
    const body = Buffer.from(r.body || '');
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      headers: new Headers({ 'content-type': r.type || '', ...(r.length !== undefined ? { 'content-length': String(r.length) } : {}) }),
      arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
    };
  });
  return calls;
}
const photoOf = (id) => Buffer.concat([PNG, Buffer.from(String(id))]);
const byZuid = (u) => /ID=(\d+)/.exec(u)[1];

test('fetches the photo with the shared connection, by zuid, without following redirects; then serves from cache', async (t) => {
  const p = load();
  const app = await appWithPeople();
  const calls = fakeZoho(t, (u) => ({ status: 200, type: 'image/png', body: photoOf(byZuid(u)) }));
  const got = await p.photoFor(app, 'Ravi@example.com');
  assert.equal(got.type, 'image/png');
  assert.deepEqual(got.body, photoOf('9001'));
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^https:\/\/contacts\.zoho\.in\/file\?ID=9001&fs=thumb$/);
  assert.equal(calls[0].init.headers.Authorization, 'Zoho-oauthtoken SHARED');
  assert.equal(calls[0].init.redirect, 'manual');
  assert.ok(calls[0].init.signal, 'the Zoho call has a timeout');
  assert.deepEqual(app.usedConnections, ['zoho_cliq']);
  await p.photoFor(app, 'ravi@example.com');
  assert.equal(calls.length, 1, 'second request is served from cache');
});

test('unknown, inactive, outside-company or zuid-less people get no photo and Zoho is never called', async (t) => {
  const p = load();
  const app = await appWithPeople();
  const calls = fakeZoho(t, () => ({ status: 200, type: 'image/png', body: PNG }));
  for (const e of ['nobody@example.com', 'gone@example.com', 'x@gmail.com', 'nozuid@example.com', '', "a'b@example.com", undefined]) {
    assert.equal(await p.photoFor(app, e), null, String(e));
  }
  assert.equal(calls.length, 0);
});

test('a login page, redirect, SVG, oversized file, error status or network failure all mean "no photo"', async (t) => {
  const cases = [
    { status: 200, type: 'text/html', body: '<html>sign in</html>' },
    { status: 302, type: '', body: '' },
    { status: 200, type: 'image/svg+xml', body: '<svg onload="x()"/>' },
    { status: 200, type: 'image/png', body: PNG, length: 5 * 1024 * 1024 },
    { status: 200, type: 'image/jpeg', body: Buffer.alloc(600 * 1024, 1) },
    { status: 401, type: 'application/json', body: '{}' },
    new Error('network down'),
  ];
  for (const c of cases) {
    const p = load();
    const app = await appWithPeople();
    t.mock.restoreAll();
    fakeZoho(t, () => c);
    assert.equal(await p.photoFor(app, 'ravi@example.com'), null, JSON.stringify(c.type || c.message));
  }
});

test('"no photo" is remembered briefly, then asked again', async (t) => {
  const p = load();
  const app = await appWithPeople();
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const calls = fakeZoho(t, () => ({ status: 404, type: 'text/plain', body: 'no' }));
  assert.equal(await p.photoFor(app, 'ravi@example.com'), null);
  assert.equal(await p.photoFor(app, 'ravi@example.com'), null);
  assert.equal(calls.length, 1);
  now += p.NEGATIVE_TTL_MS + 1;
  await p.photoFor(app, 'ravi@example.com');
  assert.equal(calls.length, 2);
});

test('photos expire after a day', async (t) => {
  const p = load();
  const app = await appWithPeople();
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const calls = fakeZoho(t, () => ({ status: 200, type: 'image/jpeg', body: PNG }));
  await p.photoFor(app, 'ravi@example.com');
  now += p.PHOTO_TTL_MS - 1;
  await p.photoFor(app, 'ravi@example.com');
  assert.equal(calls.length, 1);
  now += 2;
  await p.photoFor(app, 'ravi@example.com');
  assert.equal(calls.length, 2);
});

test('simultaneous requests for one person make one Zoho call', async (t) => {
  const p = load();
  const app = await appWithPeople();
  const calls = fakeZoho(t, async () => { await new Promise((r) => setTimeout(r, 20)); return { status: 200, type: 'image/png', body: PNG }; });
  const out = await Promise.all([1, 2, 3].map(() => p.photoFor(app, 'ravi@example.com')));
  assert.ok(out.every((x) => x && x.type === 'image/png'));
  assert.equal(calls.length, 1);
});

test('the same picture for several people is Zoho\'s blank avatar: initials are shown instead', async (t) => {
  const p = load();
  const app = await appWithPeople();
  fakeZoho(t, () => ({ status: 200, type: 'image/png', body: PNG }));
  assert.ok(await p.photoFor(app, 'ravi@example.com'));
  assert.ok(await p.photoFor(app, 'bina@example.com'));
  assert.equal(await p.photoFor(app, 'cara@example.com'), null, 'third identical image marks it as the placeholder');
  assert.equal(await p.photoFor(app, 'ravi@example.com'), null, 'already cached copies of the placeholder are dropped too');
  assert.ok(p.isPlaceholder(crypto.createHash('sha256').update(PNG).digest('hex')));
});

test('the person\'s own connected Zoho account is tried first, then the shared connection', async (t) => {
  const p = load();
  const userAuth = require('../lib/zohoUserAuth');
  t.mock.method(userAuth, 'accessFor', async (app, email) => (email === 'ravi@example.com' ? { headers: { Authorization: 'Zoho-oauthtoken RAVI' } } : null));
  const app = await appWithPeople();
  const calls = fakeZoho(t, (u, init) => (init.headers.Authorization === 'Zoho-oauthtoken RAVI'
    ? { status: 302, type: '', body: '' } // their token is not accepted by the photo service
    : { status: 200, type: 'image/webp', body: photoOf(1) }));
  const got = await p.photoFor(app, 'ravi@example.com');
  assert.equal(got.type, 'image/webp');
  assert.deepEqual(calls.map((c) => c.init.headers.Authorization), ['Zoho-oauthtoken RAVI', 'Zoho-oauthtoken SHARED']);
});

test('a missing connection or broken token store never throws', async (t) => {
  const p = load();
  const userAuth = require('../lib/zohoUserAuth');
  t.mock.method(userAuth, 'accessFor', async () => { throw new Error('db down'); });
  const app = await appWithPeople();
  app.connections = () => ({ getConnectionCredentials: async () => { throw new Error('no such connection'); } });
  const calls = fakeZoho(t, () => ({ status: 200, type: 'image/png', body: PNG }));
  assert.equal(await p.photoFor(app, 'ravi@example.com'), null);
  assert.equal(calls.length, 0);
});

test('PHOTOS_ENABLED=false turns photos off; PHOTO_SOURCE_URL / PHOTO_CONNECTION change the source', async (t) => {
  const keep = { ...process.env };
  t.after(() => { process.env = keep; });
  process.env.PHOTOS_ENABLED = 'false';
  let p = load();
  const app = await appWithPeople();
  const calls = fakeZoho(t, () => ({ status: 200, type: 'image/png', body: PNG }));
  assert.equal(await p.photoFor(app, 'ravi@example.com'), null);
  assert.equal(calls.length, 0);
  process.env.PHOTOS_ENABLED = 'true';
  process.env.PHOTO_SOURCE_URL = 'https://profile.zoho.in/file?ID={zuid}&t=user&fs=thumb';
  process.env.PHOTO_CONNECTION = 'zoho_profile';
  p = load();
  await p.photoFor(app, 'ravi@example.com');
  assert.equal(calls[0].url, 'https://profile.zoho.in/file?ID=9001&t=user&fs=thumb');
  assert.deepEqual(app.usedConnections, ['zoho_profile']);
  process.env.PHOTO_SOURCE_URL = 'http://evil.example.com/{zuid}';
  p = load();
  assert.equal(await p.photoFor(app, 'bina@example.com'), null, 'only https Zoho hosts are ever called');
  assert.equal(calls.length, 1);
});

// ---- Over HTTP, like the website ----
test('GET /users/photo: image with private day-long caching, 404 without a photo, 401 when signed out', async (t) => {
  const data = await appWithPeople();
  catalyst.initialize = (req, opts = {}) => (opts.scope === 'admin' ? data : {
    userManagement: () => ({
      getCurrentUser: async () => (req.headers['x-test-user'] ? { email_id: 'bina@example.com', first_name: 'Bina', zuid: 9002, role_details: { role_name: 'App User' } } : null),
    }),
  });
  for (const m of ['../index', '../lib/userPhoto']) delete require.cache[require.resolve(m)];
  const server = require('../index').listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  fakeZoho(t, (u) => (byZuid(u) === '9001' ? { status: 200, type: 'image/jpeg', body: photoOf(9001) } : { status: 404, type: 'text/plain', body: '' }));
  const get = (path, signedIn = true) => fetch(base + path, { headers: signedIn ? { 'x-test-user': '1' } : {} });

  let r = await get('/users/photo?email=ravi%40example.com');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/jpeg');
  assert.equal(r.headers.get('cache-control'), 'private, max-age=86400');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), photoOf(9001));

  r = await get('/users/photo?email=cara%40example.com');
  assert.equal(r.status, 404);
  assert.match(r.headers.get('cache-control'), /^private, max-age=\d+$/);
  r = await get('/users/photo?email=nobody%40example.com');
  assert.equal(r.status, 404);
  r = await get('/users/photo');
  assert.equal(r.status, 404);
  r = await get('/users/photo?email=ravi%40example.com', false);
  assert.equal(r.status, 401);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const body = await r.text();
  assert.doesNotMatch(body, /SHARED|oauthtoken/);
});
