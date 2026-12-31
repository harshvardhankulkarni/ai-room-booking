const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeApp } = require('../../booking_api/test/fakeCatalyst');
const backup = require('../backup');

// 2026-10-13 01:10 IST = 2026-10-12 19:40 UTC
const at = (istStamp) => () => Date.parse(`${istStamp.replace(' ', 'T')}:00+05:30`);

function setup({ objects = [], failPut = false } = {}) {
  const app = createFakeApp();
  const store = {
    puts: [], deleted: [], dumps: 0,
  };
  app.__store = {
    dump: async () => {
      store.dumps += 1;
      return {
        Rooms: [{ ROWID: '1', name: 'Meeting Room' }],
        Bookings: [{ ROWID: '2', title: 'Standup' }],
        Settings: [
          { ROWID: '3', setting_key: 'bot_api_key', value: 'SECRET' },
          { ROWID: '4', setting_key: 'zoho_oauth_client_secret', value: 'SECRET' },
          { ROWID: '5', setting_key: 'zoho_token_key', value: 'SECRET' },
          { ROWID: '6', setting_key: 'rooms_seeded', value: 'true' },
        ],
        UserZohoTokens: [{ ROWID: '7', user_email: 'asha.rao@example.com', refresh_token: 'SECRET' }],
      };
    },
  };
  app.stratus = () => ({
    bucket: (name) => {
      store.bucket = name;
      return {
        putObject: async (key, body) => { if (failPut) throw new Error('Stratus refused'); store.puts.push({ key, body: JSON.parse(body) }); return true; },
        async* listIterableObjects() { for (const key of objects) yield { keyDetails: { key } }; }, // like the SDK's StratusObject
        deleteObject: async (key) => { store.deleted.push(key); return true; },
      };
    },
  });
  return { app, store };
}

test.beforeEach(() => {
  process.env.BACKUP_BUCKET = 'roombooking-backups';
  delete process.env.BACKUP_KEEP_DAYS;
});

test('after 01:00 IST: one copy of every table goes to Stratus as backups/<date>.json, without secrets', async () => {
  const { app, store } = setup();
  const done = await backup.run(app, { now: at('2026-10-13 01:10') });
  assert.equal(done, true);
  assert.equal(store.bucket, 'roombooking-backups');
  assert.equal(store.puts.length, 1);
  const { key, body } = store.puts[0];
  assert.equal(key, 'backups/2026-10-13.json');
  assert.deepEqual(body.tables.Rooms, [{ ROWID: '1', name: 'Meeting Room' }]);
  assert.equal(body.tables.Bookings.length, 1);
  assert.deepEqual(body.tables.Settings.map((r) => r.setting_key), ['rooms_seeded']);
  assert.equal(body.tables.UserZohoTokens, undefined, 'Zoho tokens are never copied (people reconnect)');
  assert.ok(!JSON.stringify(body).includes('SECRET'));
  assert.equal(body.counts.Bookings, 1);
});

test('only once a night', async () => {
  const { app, store } = setup();
  await backup.run(app, { now: at('2026-10-13 01:10') });
  assert.equal(await backup.run(app, { now: at('2026-10-13 01:11') }), false);
  assert.equal(store.puts.length, 1);
});

test('outside 01:00–02:00 IST nothing is read or written', async () => {
  const { app, store } = setup();
  for (const t of ['2026-10-13 00:59', '2026-10-13 02:00', '2026-10-13 14:30']) {
    assert.equal(await backup.run(app, { now: at(t) }), false);
  }
  assert.equal(store.dumps, 0);
  assert.equal((app.tables.Settings || []).length, 0);
});

test('backups older than 30 days are deleted; newer ones and other files stay', async () => {
  const objects = ['backups/2026-09-12.json', 'backups/2026-09-13.json', 'backups/2026-10-12.json', 'notes/readme.txt'];
  const { app, store } = setup({ objects });
  await backup.run(app, { now: at('2026-10-13 01:10') });
  assert.deepEqual(store.deleted, ['backups/2026-09-12.json']);
});

test('BACKUP_KEEP_DAYS changes how long backups are kept', async () => {
  process.env.BACKUP_KEEP_DAYS = '7';
  const { app, store } = setup({ objects: ['backups/2026-10-05.json', 'backups/2026-10-06.json'] });
  await backup.run(app, { now: at('2026-10-13 01:10') });
  assert.deepEqual(store.deleted, ['backups/2026-10-05.json']);
});

test('no BACKUP_BUCKET: backups are off', async () => {
  delete process.env.BACKUP_BUCKET;
  const { app, store } = setup();
  assert.equal(await backup.run(app, { now: at('2026-10-13 01:10') }), false);
  assert.equal(store.dumps, 0);
});

test('a failed upload throws (so admins are alerted) and is retried at most 3 times, 15 minutes apart', async () => {
  const { app, store } = setup({ failPut: true });
  const tryAt = (t) => backup.run(app, { now: at(t) });
  await assert.rejects(tryAt('2026-10-13 01:00'), /Stratus refused.*try 1 of 3/);
  assert.equal(await tryAt('2026-10-13 01:10'), false, 'waits 15 minutes');
  await assert.rejects(tryAt('2026-10-13 01:15'), /try 2 of 3/);
  await assert.rejects(tryAt('2026-10-13 01:30'), /try 3 of 3/);
  assert.equal(await tryAt('2026-10-13 01:45'), false, 'gives up for tonight');
  assert.equal(store.dumps, 3);
});

test('a later success after a failed try is recorded as done', async () => {
  const { app, store } = setup({ failPut: true });
  await assert.rejects(backup.run(app, { now: at('2026-10-13 01:00') }));
  app.stratus = setup().app.stratus; // Stratus is back
  assert.equal(await backup.run(app, { now: at('2026-10-13 01:15') }), true);
  assert.equal(await backup.run(app, { now: at('2026-10-13 01:30') }), false);
  void store;
});
