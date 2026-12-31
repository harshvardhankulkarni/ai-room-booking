// Deploy to Catalyst with secrets that must never live in the project files.
// Secrets come from ~/.roombooking/secrets.json (or ROOMBOOKING_SECRETS), e.g. { "DATABASE_URL": "postgresql://..." }.
// They are written into the functions' catalyst-config.json only for the deploy, then the files are restored.
//   node scripts/deploy.js                      -> all functions + client
//   node scripts/deploy.js functions:notifier   -> just that target (any catalyst --only list)
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const secretsFile = process.env.ROOMBOOKING_SECRETS || path.join(os.homedir(), '.roombooking', 'secrets.json');
const FUNCTIONS = ['booking_api', 'notifier', 'sync_users', 'scheduled_reports'];
const KEYS = ['DATABASE_URL'];

if (!fs.existsSync(secretsFile)) {
  console.error(`No secrets file at ${secretsFile}. Without DATABASE_URL the app uses Catalyst NoSQL.`);
  process.exit(1);
}
const secrets = JSON.parse(fs.readFileSync(secretsFile, 'utf8'));
const only = process.argv[2] || [...FUNCTIONS.map((f) => `functions:${f}`), 'functions:user_validation', 'client'].join(',');

const originals = new Map();
try {
  for (const fn of FUNCTIONS) {
    const file = path.join(root, 'functions', fn, 'catalyst-config.json');
    const text = fs.readFileSync(file, 'utf8');
    originals.set(file, text);
    const cfg = JSON.parse(text);
    cfg.deployment.env_variables = cfg.deployment.env_variables || {};
    for (const k of KEYS) if (secrets[k]) cfg.deployment.env_variables[k] = secrets[k];
    fs.writeFileSync(file, `${JSON.stringify(cfg, null, 2)}\n`);
  }
  const r = spawnSync('catalyst', ['deploy', '--only', only], { cwd: root, stdio: 'inherit', shell: true });
  process.exitCode = r.status === null ? 1 : r.status;
} finally {
  for (const [file, text] of originals) fs.writeFileSync(file, text); // secrets never stay in the project
}
