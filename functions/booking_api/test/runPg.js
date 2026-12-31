// Re-run a package's tests with FAKE_BACKEND=pg: lib/pgStore on a real Postgres (Supabase), one
// throw-away schema per app. Needs PG_TEST_URL (the roombooking_test login); skipped without it.
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// Falls back to the private secrets file (~/.roombooking/secrets.json, never in the project).
if (!process.env.PG_TEST_URL) {
  try {
    const file = process.env.ROOMBOOKING_SECRETS || path.join(require('os').homedir(), '.roombooking', 'secrets.json');
    process.env.PG_TEST_URL = JSON.parse(fs.readFileSync(file, 'utf8')).PG_TEST_URL || '';
  } catch (e) { /* no secrets file */ }
}
if (!process.env.PG_TEST_URL) {
  console.log('PG_TEST_URL not set: Postgres tests skipped');
  process.exit(0);
}
const dir = path.resolve(process.argv[2] || 'test');
const only = process.argv.slice(3);
const files = (only.length ? only : fs.readdirSync(dir).filter((f) => f.endsWith('.test.js'))).map((f) => path.join(dir, f));
const r = spawnSync(process.execPath, ['--test', '--test-concurrency=4', ...files], { stdio: 'inherit', env: { ...process.env, FAKE_BACKEND: 'pg' } });
process.exit(r.status === null ? 1 : r.status);
