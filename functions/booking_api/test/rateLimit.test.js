const test = require('node:test');
const assert = require('node:assert/strict');
const { rateLimit } = require('../lib/rateLimit');

// Minimal Express stand-ins.
const req = (email, method = 'GET', ip = '10.0.0.1') => ({ method, ip, user: email ? { email } : undefined });
function call(mw, r) {
  const res = {
    statusCode: 200, headers: {}, body: null,
    set(k, v) { this.headers[k] = v; return this; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
  let passed = false;
  mw(r, res, () => { passed = true; });
  return { passed, res };
}

test('lets a person make up to the limit of requests in a minute, then answers 429 with when to retry', () => {
  let now = 1_000_000;
  const mw = rateLimit({ limit: 3, windowMs: 60000, now: () => now });
  for (let i = 0; i < 3; i += 1) assert.ok(call(mw, req('a@example.com')).passed);
  const blocked = call(mw, req('a@example.com'));
  assert.equal(blocked.passed, false);
  assert.equal(blocked.res.statusCode, 429);
  assert.match(blocked.res.body.error, /too many requests/i);
  assert.equal(blocked.res.body.code, 'RATE_LIMITED');
  assert.ok(Number(blocked.res.headers['Retry-After']) > 0);
  now += 60000;
  assert.ok(call(mw, req('a@example.com')).passed, 'a new minute starts a new count');
});

test('each person has their own count', () => {
  const mw = rateLimit({ limit: 1, windowMs: 60000, now: () => 5 });
  assert.ok(call(mw, req('a@example.com')).passed);
  assert.ok(call(mw, req('b@example.com')).passed);
  assert.equal(call(mw, req('a@example.com')).passed, false);
});

test('requests without a signed-in person are counted by address', () => {
  const mw = rateLimit({ limit: 1, windowMs: 60000, now: () => 5 });
  assert.ok(call(mw, req(null, 'GET', '1.1.1.1')).passed);
  assert.ok(call(mw, req(null, 'GET', '2.2.2.2')).passed);
  assert.equal(call(mw, req(null, 'GET', '1.1.1.1')).passed, false);
});

test('a write-only limit ignores reads', () => {
  const mw = rateLimit({ limit: 1, windowMs: 60000, now: () => 5, writesOnly: true });
  assert.ok(call(mw, req('a@example.com', 'GET')).passed);
  assert.ok(call(mw, req('a@example.com', 'GET')).passed);
  assert.ok(call(mw, req('a@example.com', 'POST')).passed);
  assert.equal(call(mw, req('a@example.com', 'DELETE')).passed, false);
});

test('old counts are forgotten so memory stays small', () => {
  let now = 0;
  const mw = rateLimit({ limit: 5, windowMs: 1000, now: () => now });
  for (let i = 0; i < 50; i += 1) call(mw, req(`u${i}@example.com`));
  now += 5000;
  call(mw, req('late@example.com'));
  assert.equal(mw.size(), 1);
});
