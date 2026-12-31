import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRoute, hrefFor, legacyTarget } from '../src/router.js';

const at = (path, search = '') => parseRoute(path, search);

test('the app root is the Today page', () => {
  assert.deepEqual(at('/app/'), { page: 'today', section: '', params: {} });
  assert.deepEqual(at('/app'), { page: 'today', section: '', params: {} });
  assert.deepEqual(at('/app/index.html'), { page: 'today', section: '', params: {} });
});

test('each page has its own address, with no "#"', () => {
  for (const page of ['schedule', 'meetings', 'reports', 'admin', 'help']) assert.equal(at(`/app/${page}`).page, page);
  assert.equal(at('/app/reports/').page, 'reports');
});

test('a sub-section and query values are read from the address', () => {
  assert.deepEqual(at('/app/admin/holidays'), { page: 'admin', section: 'holidays', params: {} });
  assert.deepEqual(at('/app/meetings', '?id=123'), { page: 'meetings', section: '', params: { id: '123' } });
  assert.deepEqual(at('/app/schedule', '?date=2026-10-14&view=week').params, { date: '2026-10-14', view: 'week' });
});

test('an unknown address is a 404 that remembers what was asked for', () => {
  assert.deepEqual(at('/app/nothing-here'), { page: 'notFound', section: '', params: {}, path: '/nothing-here' });
});

test('addresses are built the same way they are read', () => {
  assert.equal(hrefFor('today'), '/app/');
  assert.equal(hrefFor('schedule'), '/app/schedule');
  assert.equal(hrefFor('admin', { section: 'zoho' }), '/app/admin/zoho');
  assert.equal(hrefFor('meetings', { id: 7 }), '/app/meetings?id=7');
  const [path, search] = hrefFor('schedule', { date: '2026-10-20' }).split('?');
  assert.deepEqual(at(path, `?${search}`).params, { date: '2026-10-20' });
});

test('old "#" links (Cliq messages, emails, bookmarks) move to the new address', () => {
  assert.equal(legacyTarget('#book'), '/app/schedule');
  assert.equal(legacyTarget('#mine'), '/app/meetings');
  assert.equal(legacyTarget('#reports'), '/app/reports');
  assert.equal(legacyTarget('#/meetings?id=12'), '/app/meetings?id=12');
  assert.equal(legacyTarget('#/admin/holidays'), '/app/admin/holidays');
  assert.equal(legacyTarget('#/'), '/app/');
  assert.equal(legacyTarget(''), null);
  assert.equal(legacyTarget('#main'), null, 'in-page anchors are left alone');
});
