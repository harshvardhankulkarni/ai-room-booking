const test = require('node:test');
const assert = require('node:assert');
const cliq = require('../channels/cliq');

// Connection header comes from the fake app; every Cliq call is recorded instead of sent.
const app = { connections: () => ({ getConnectionCredentials: async () => ({ headers: { Authorization: 'Zoho-oauthtoken t' } }) }) };
const people = [{ email: 'a@example.com', zuid: '111' }, { email: 'b@example.com', zuid: '' }];

function fakeCliq(t, { botFails = false } = {}) {
  const calls = [];
  t.mock.method(global, 'fetch', async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    const isBot = url.includes('/bots/');
    return isBot && botFails
      ? { ok: false, status: 404, text: async () => '{"code":"bot_not_found"}' }
      : { ok: true, status: 200, text: async () => '{}' };
  });
  return calls;
}

function env(t, vars) {
  const before = { ...process.env };
  Object.assign(process.env, vars);
  t.after(() => { for (const k of Object.keys(vars)) { if (k in before) process.env[k] = before[k]; else delete process.env[k]; } });
}

test('with the bot set up, people with a Zoho id hear from the bot, others get a direct message', async (t) => {
  env(t, { CLIQ_ENABLED: 'true', CLIQ_BOT: 'roombot' });
  const calls = fakeCliq(t);
  await cliq.sendDM(app, people, 'hi');
  assert.deepStrictEqual(calls.map((c) => c.url.split('/v2/')[1]), ['bots/roombot/message', 'buddies/b%40example.com/message']);
  assert.strictEqual(calls[0].body.userids, '111');
});

test('without a bot configured, everyone gets a direct message (no Cliq setup needed)', async (t) => {
  env(t, { CLIQ_ENABLED: 'true', CLIQ_BOT: '' });
  const calls = fakeCliq(t);
  await cliq.sendDM(app, people, 'hi');
  assert.deepStrictEqual(calls.map((c) => c.url.split('/v2/')[1]).sort(), ['buddies/a%40example.com/message', 'buddies/b%40example.com/message']);
});

test('if the bot is missing in Cliq, its recipients still get the message directly', async (t) => {
  env(t, { CLIQ_ENABLED: 'true', CLIQ_BOT: 'roombot' });
  const calls = fakeCliq(t, { botFails: true });
  t.mock.method(console, 'warn', () => {});
  await cliq.sendDM(app, people, 'hi', { buttons: [] });
  const direct = calls.filter((c) => c.url.includes('/buddies/')).map((c) => c.url.split('/v2/')[1]).sort();
  assert.deepStrictEqual(direct, ['buddies/a%40example.com/message', 'buddies/b%40example.com/message']);
  assert.ok(calls.filter((c) => c.url.includes('/buddies/')).every((c) => c.body.text === 'hi'));
});

test('nothing is sent while Cliq is switched off', async (t) => {
  env(t, { CLIQ_ENABLED: 'false', CLIQ_BOT: 'roombot' });
  const calls = fakeCliq(t);
  await cliq.sendDM(app, people, 'hi');
  assert.strictEqual(calls.length, 0);
});

test('if Cliq rejects the card layout, the message still goes out as plain text', async (t) => {
  env(t, { CLIQ_ENABLED: 'true', CLIQ_BOT: 'roombot' });
  t.mock.method(console, 'warn', () => {});
  const calls = [];
  t.mock.method(global, 'fetch', async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    return body.slides ? { ok: false, status: 400, text: async () => '{"code":"invalid_card"}' } : { ok: true, status: 200, text: async () => '{}' };
  });
  const card = { card: { title: 'Meeting invitation' }, slides: [{ type: 'label', data: [] }], buttons: [] };
  await cliq.sendDM(app, [{ email: 'a@example.com', zuid: '111' }], 'Invite text', card);
  const delivered = calls.filter((c) => !c.body.slides);
  assert.equal(delivered.length, 1, 'one plain-text delivery');
  assert.equal(delivered[0].body.text, 'Invite text');
  assert.ok(delivered[0].url.includes('/bots/roombot/'), 'still from the bot');
});
