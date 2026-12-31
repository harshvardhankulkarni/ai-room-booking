// When Catalyst's free usage limit is reached, people see what happened, not "Something went wrong".
const test = require('node:test');
const assert = require('node:assert/strict');
const catalyst = require('zcatalyst-sdk-node');

test('usage limit reached: a clear 503 message', async (t) => {
  const quota = () => { const e = new Error('You have exhausted the free tier allowance for Datastore - Fetch.'); e.code = 'FREE_USAGE_LIMIT_REACHED'; throw e; };
  const data = { zcql: () => ({ executeZCQLQuery: async () => quota() }), datastore: () => ({ table: () => ({ insertRow: async () => quota() }) }) };
  t.mock.method(catalyst, 'initialize', (req, opts = {}) => (opts.scope === 'admin' ? data : {
    userManagement: () => ({ getCurrentUser: async () => ({ email_id: 'a@example.com', first_name: 'A', role_details: { role_name: 'App User' } }) }),
  }));
  const app = require('../index');
  const server = app.listen(0);
  t.after(() => server.close());
  const res = await fetch(`http://127.0.0.1:${server.address().port}/rooms`);
  const body = await res.json();
  assert.equal(res.status, 503);
  assert.match(body.error, /usage limit/i);
  assert.equal(body.code, 'USAGE_LIMIT');
});

async function callWith(t, failure, headers = {}) {
  const fail = () => { throw failure(); };
  const data = { zcql: () => ({ executeZCQLQuery: async () => fail() }), datastore: () => ({ table: () => ({ insertRow: async () => fail() }) }) };
  t.mock.method(catalyst, 'initialize', (req, opts = {}) => (opts.scope === 'admin' ? data : {
    userManagement: () => ({ getCurrentUser: async () => ({ email_id: 'a@example.com', first_name: 'A', role_details: { role_name: 'App User' } }) }),
  }));
  delete require.cache[require.resolve('../index')];
  const app = require('../index');
  const server = app.listen(0);
  t.after(() => server.close());
  const res = await fetch(`http://127.0.0.1:${server.address().port}/rooms`, { headers });
  return { status: res.status, body: await res.json() };
}

test('database unreachable: a clear "try again" 503, not "Something went wrong"', async (t) => {
  const { status, body } = await callWith(t, () => { const e = new Error("Can't reach the booking database right now. Please try again in a minute."); e.code = 'STORE_UNAVAILABLE'; return e; });
  assert.equal(status, 503);
  assert.equal(body.code, 'STORE_UNAVAILABLE');
  assert.match(body.error, /try again/i);
});

test('Cliq bot calls see the storage problem too, not "Not signed in"', async (t) => {
  const { status, body } = await callWith(t, () => { const e = new Error('You have exhausted the free tier allowance for NoSQL.'); e.code = 'FREE_USAGE_LIMIT_REACHED'; return e; },
    { 'x-bot-key': 'k', 'x-acting-user': 'a@example.com' });
  assert.equal(status, 503);
  assert.equal(body.code, 'USAGE_LIMIT');
});

test('API responses: no framework banner, never cached, no referrer, no camera/mic/location', async (t) => {
  t.mock.method(catalyst, 'initialize', (req, opts = {}) => (opts.scope === 'admin' ? { zcql: () => ({ executeZCQLQuery: async () => [] }), datastore: () => ({ table: () => ({}) }) } : {
    userManagement: () => ({ getCurrentUser: async () => null }),
  }));
  delete require.cache[require.resolve('../index')];
  const app = require('../index');
  const server = app.listen(0);
  t.after(() => server.close());
  const res = await fetch(`http://127.0.0.1:${server.address().port}/rooms`);
  assert.equal(res.headers.get('x-powered-by'), null);
  assert.match(res.headers.get('cache-control') || '', /no-store/);
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.match(res.headers.get('permissions-policy') || '', /camera=\(\)/);
});
