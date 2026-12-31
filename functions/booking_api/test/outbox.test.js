const test = require('node:test');
const assert = require('node:assert/strict');
const { createFakeApp } = require('./fakeCatalyst');
const { enqueue } = require('../lib/outbox');

// The fake app plus Catalyst Job Scheduling, recording every job submitted.
function appWithJobs({ fail = false } = {}) {
  const app = createFakeApp();
  const jobs = [];
  app.jobScheduling = () => ({
    job: () => ({
      submitJob: async (meta) => {
        if (fail) throw new Error('job pool unavailable');
        jobs.push(meta);
        return { job_id: '1' };
      },
    }),
  });
  return { app, jobs };
}

test('queuing a notification starts the notifier straight away, once per request', async () => {
  const { app, jobs } = appWithJobs();
  await enqueue(app, 'BOOKING_CONFIRMED', '10000000000479019');
  await enqueue(app, 'PARTICIPANTS_CHANGED', '10000000000479019');
  assert.equal(app.tables.NotificationOutbox.length, 2, 'both messages are queued');
  assert.equal(jobs.length, 1, 'one immediate run covers everything queued in this request');
  assert.equal(jobs[0].target_type, 'Function');
  assert.equal(jobs[0].target_name, 'notifier');
  assert.equal(jobs[0].jobpool_name, 'room_booking_jobs');
});

test('if the immediate run cannot be started, the message still waits safely for the minute run', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const { app } = appWithJobs({ fail: true });
  await enqueue(app, 'BOOKING_CONFIRMED', '10000000000479019');
  assert.equal(app.tables.NotificationOutbox[0].status, 'PENDING');
});

test('an app without job scheduling (tests, local serve) just queues', async () => {
  const app = createFakeApp();
  await enqueue(app, 'BOOKING_CONFIRMED', '1');
  assert.equal(app.tables.NotificationOutbox.length, 1);
});

test('admins can see recent notification jobs: which steps ran, which failed and why', async () => {
  const { integrationStatus } = require('../lib/outbox');
  const app = createFakeApp();
  const t = app.datastore().table('NotificationOutbox');
  await t.insertRow({ type: 'BOOKING_CONFIRMED', booking_id: '7', status: 'DONE', attempts: 0, payload: JSON.stringify({ done: { calendar: true, 'cliq:organizer': true }, failed: { calendar: 'PUT → 400: ETAG_MISMATCH' } }) });
  await t.insertRow({ type: 'DETAILS_CHANGED', booking_id: '7', status: 'PENDING', attempts: 1, payload: JSON.stringify({ by: 'Host' }) });
  const out = await integrationStatus(app, { limit: 10 });
  assert.equal(out.length, 2);
  assert.deepEqual(out.map((x) => x.type), ['DETAILS_CHANGED', 'BOOKING_CONFIRMED'], 'newest first');
  assert.deepEqual(out[1].failed, { calendar: 'PUT → 400: ETAG_MISMATCH' });
  assert.deepEqual(out[1].done, ['calendar', 'cliq:organizer']);
  assert.equal(out[0].status, 'PENDING');
});
