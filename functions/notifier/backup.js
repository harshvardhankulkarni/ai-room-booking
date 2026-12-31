// Nightly copy of the booking data to Catalyst Stratus (bucket BACKUP_BUCKET), as
// backups/<YYYY-MM-DD>.json, kept BACKUP_KEEP_DAYS (default 30). Runs once between 01:00 and
// 02:00 IST from the every-minute notifier. Secrets are never copied: Zoho tokens (people
// reconnect after a restore) and Settings rows holding keys / secrets / locks.
const MARK = 'last_backup_date'; // value: "<date>" when done, "<date>|<tries>|<ms>" after failed tries
const MAX_TRIES = 3;
const RETRY_MS = 15 * 60000;
const SKIP_TABLES = new Set(['UserZohoTokens']);
const SECRET_SETTING = /key|secret|token|lock/i;

const istDate = (ms) => new Date(ms + 330 * 60000).toISOString().slice(0, 10);
const istHour = (ms) => new Date(ms + 330 * 60000).getUTCHours();
const daysBefore = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) - n * 86400000).toISOString().slice(0, 10);

async function mark(app) {
  const rows = await app.zcql().executeZCQLQuery(`SELECT * FROM Settings WHERE setting_key = '${MARK}'`);
  return rows.length ? rows[0].Settings : null;
}

function cleanTables(tables) {
  const out = {};
  for (const [name, rows] of Object.entries(tables)) {
    if (SKIP_TABLES.has(name)) continue;
    out[name] = name === 'Settings' ? rows.filter((r) => !SECRET_SETTING.test(String(r.setting_key))) : rows;
  }
  return out;
}

/** Returns true when a backup was written this run. Throws when it failed (retried next run). */
async function run(app, { now = Date.now } = {}) {
  const bucketName = process.env.BACKUP_BUCKET;
  const t = now();
  if (!bucketName || istHour(t) !== 1) return false;
  const date = istDate(t);
  const done = await mark(app);
  const [day, tries = 0, last = 0] = String((done && done.value) || '').split('|');
  const triedTonight = day === date ? Number(tries) : 0;
  if (day === date && !tries) return false; // already backed up tonight
  if (triedTonight >= MAX_TRIES || (triedTonight && t - Number(last) < RETRY_MS)) return false;

  const settings = app.datastore().table('Settings');
  const save = (value) => (done ? settings.updateRow({ ROWID: done.ROWID, value }) : settings.insertRow({ setting_key: MARK, value }));
  const bucket = app.stratus().bucket(bucketName);
  try {
    if (!app.__store || !app.__store.dump) throw new Error('Backups need the Postgres data store (DATABASE_URL)');
    const tables = cleanTables(await app.__store.dump());
    const counts = Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.length]));
    await bucket.putObject(`backups/${date}.json`, JSON.stringify({ taken_at: new Date(t).toISOString(), counts, tables }));
  } catch (err) {
    await save(`${date}|${triedTonight + 1}|${t}`);
    throw new Error(`${(err && err.message) || err} (try ${triedTonight + 1} of ${MAX_TRIES})`);
  }
  await save(date);

  const oldest = daysBefore(date, Number(process.env.BACKUP_KEEP_DAYS || 30));
  for await (const obj of bucket.listIterableObjects({ prefix: 'backups/' })) {
    const key = String((obj.keyDetails && obj.keyDetails.key) || obj.key || '');
    const m = /^backups\/(\d{4}-\d{2}-\d{2})\.json$/.exec(key);
    if (m && m[1] < oldest) await bucket.deleteObject(key);
  }
  return true;
}

module.exports = { run };
