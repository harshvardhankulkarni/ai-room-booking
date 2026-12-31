// Settings per environment: Production starts with an empty function environment in Catalyst, so the
// non-secret settings come from the code, chosen by the environment Catalyst reports (app.config.environment).
const test = require('node:test');
const assert = require('node:assert/strict');

const KEYS = ['APP_URL', 'PG_SCHEMA', 'CLIQ_ENABLED', 'CALENDAR_CONNECTION', 'MEETING_CONNECTION', 'CLIQ_FUNCTION_OWNER', 'CATALYST_ENVIRONMENT', 'DATABASE_URL'];
function withCleanEnv(t) {
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  t.after(() => { for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });
  delete require.cache[require.resolve('../lib/runtimeConfig')];
  return require('../lib/runtimeConfig');
}

test('Production (empty environment): production address and schema, Cliq/Calendar/Meeting switched on', (t) => {
  const rc = withCleanEnv(t);
  assert.equal(rc.applyRuntimeConfig({ config: { environment: 'Production' } }), 'Production');
  assert.equal(process.env.APP_URL, 'https://your-app.catalystserverless.in/app/');
  assert.equal(process.env.PG_SCHEMA, 'roombooking_prod');
  assert.equal(process.env.CLIQ_ENABLED, 'true');
  assert.equal(process.env.CALENDAR_CONNECTION, 'zoho_calender');
  assert.equal(process.env.MEETING_CONNECTION, 'zohomeetings');
  assert.equal(process.env.CATALYST_ENVIRONMENT, 'Production');
  assert.equal(process.env.DATABASE_URL, undefined, 'secrets are never built in');
});

test('Development: development address and schema', (t) => {
  const rc = withCleanEnv(t);
  rc.applyRuntimeConfig({ config: { environment: 'Development' } });
  assert.equal(process.env.APP_URL, 'https://your-app.development.catalystserverless.in/app/');
  assert.equal(process.env.PG_SCHEMA, 'roombooking');
});

test('a value set in the console always wins', (t) => {
  const rc = withCleanEnv(t);
  process.env.APP_URL = 'https://rooms.example.com/app/index.html';
  process.env.CLIQ_ENABLED = 'false';
  rc.applyRuntimeConfig({ config: { environment: 'Production' } });
  assert.equal(process.env.APP_URL, 'https://rooms.example.com/app/index.html');
  assert.equal(process.env.CLIQ_ENABLED, 'false');
});

test('not running on Catalyst (tests, local scripts): nothing is changed', (t) => {
  const rc = withCleanEnv(t);
  assert.equal(rc.applyRuntimeConfig({}), null);
  assert.equal(rc.applyRuntimeConfig(undefined), null);
  assert.equal(process.env.CLIQ_ENABLED, undefined);
});

test('every function uses the same runtimeConfig.js', () => {
  const fs = require('fs');
  const path = require('path');
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', '..', p), 'utf8');
  const main = read('booking_api/lib/runtimeConfig.js');
  for (const d of ['notifier', 'sync_users', 'scheduled_reports']) assert.equal(read(`${d}/runtimeConfig.js`), main, d);
});
