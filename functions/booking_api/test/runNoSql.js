// Re-run a package's tests with FAKE_BACKEND=nosql (lib/nosqlStore on a fake NoSQL table).
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const dir = path.resolve(process.argv[2] || 'test');
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.test.js')).map((f) => path.join(dir, f));
const r = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit', env: { ...process.env, FAKE_BACKEND: 'nosql' } });
process.exit(r.status === null ? 1 : r.status);
