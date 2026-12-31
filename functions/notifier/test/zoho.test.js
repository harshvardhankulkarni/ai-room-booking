const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { zohoFetch } = require('../zoho');

// A fake Catalyst app whose Connections component hands out a header per connection link name.
function fakeApp(asked) {
  return {
    connections: () => ({
      getConnectionCredentials: async (name) => {
        asked.push(name);
        return { headers: { Authorization: `Zoho-oauthtoken token-for-${name}` }, parameters: {} };
      },
    }),
  };
}

function captureFetch(t, status = 200, body = '{"ok":true}') {
  const calls = [];
  t.mock.method(global, 'fetch', async (url, init) => {
    calls.push({ url, init });
    return { ok: status < 400, status, text: async () => body };
  });
  return calls;
}

test('zohoFetch authorizes with the zoho_cliq Catalyst connection by default', async (t) => {
  delete process.env.ZOHO_CONNECTION;
  const asked = [];
  const calls = captureFetch(t);
  const res = await zohoFetch(fakeApp(asked), 'https://cliq.zoho.in/api/v2/bots/roombot/message', { method: 'POST', body: '{}' });
  assert.deepStrictEqual(res, { ok: true });
  assert.deepStrictEqual(asked, ['zoho_cliq']);
  assert.strictEqual(calls[0].init.headers.Authorization, 'Zoho-oauthtoken token-for-zoho_cliq');
  assert.strictEqual(calls[0].init.headers['Content-Type'], 'application/json');
});

test('ZOHO_CONNECTION renames the default connection', async (t) => {
  process.env.ZOHO_CONNECTION = 'rb_zoho';
  t.after(() => { delete process.env.ZOHO_CONNECTION; });
  const asked = [];
  captureFetch(t);
  await zohoFetch(fakeApp(asked), 'https://cliq.zoho.in/api/v2/users');
  assert.deepStrictEqual(asked, ['rb_zoho']);
});

test('a caller can use its own connection (e.g. CRM scopes live in another connection)', async (t) => {
  const asked = [];
  const calls = captureFetch(t);
  await zohoFetch(fakeApp(asked), 'https://www.zohoapis.in/crm/v6/Events', { method: 'POST', connection: 'zoho_crm' });
  assert.deepStrictEqual(asked, ['zoho_crm']);
  assert.strictEqual(calls[0].init.connection, undefined, 'connection name is not sent to Zoho');
});

test('a Zoho error response is raised with status and text', async (t) => {
  captureFetch(t, 401, '{"code":"INVALID_OAUTHSCOPE"}');
  await assert.rejects(zohoFetch(fakeApp([]), 'https://cliq.zoho.in/api/v2/users'), /401: .*INVALID_OAUTHSCOPE/);
});

test('all functions share the same zoho.js', () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', '..', p), 'utf8');
  const notifier = read('notifier/zoho.js');
  assert.strictEqual(read('sync_users/zoho.js'), notifier);
  assert.strictEqual(read('booking_api/lib/zoho.js'), notifier);
});

test('all functions share the same nosqlStore.js', () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', '..', p), 'utf8');
  const main = read('booking_api/lib/nosqlStore.js');
  for (const p of ['notifier/nosqlStore.js', 'sync_users/nosqlStore.js', 'scheduled_reports/nosqlStore.js']) assert.strictEqual(read(p), main, p);
});

test('all functions share the same zohoUserAuth.js', () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', '..', p), 'utf8');
  assert.strictEqual(read('notifier/zohoUserAuth.js'), read('booking_api/lib/zohoUserAuth.js'));
});

test('all functions share the same pgStore.js and Supabase certificate', () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', '..', p), 'utf8');
  for (const f of ['pgStore.js', 'supabase-ca.crt']) {
    const main = read(`booking_api/lib/${f}`);
    for (const d of ['notifier', 'sync_users', 'scheduled_reports']) assert.strictEqual(read(`${d}/${f}`), main, `${d}/${f}`);
  }
});
