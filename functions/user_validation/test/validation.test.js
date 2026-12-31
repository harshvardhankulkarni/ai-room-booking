const test = require('node:test');
const assert = require('node:assert/strict');
const catalyst = require('zcatalyst-sdk-node');

// Run the sign-up validator with a given email and return what it answered Catalyst.
function run(email) {
  const original = catalyst.initialize;
  catalyst.initialize = () => ({ userManagement: () => ({ getSignupValidationRequest: () => ({ user_details: { email_id: email, first_name: 'A', last_name: 'B' } }) }) });
  let written = '';
  let closed = false;
  try {
    delete require.cache[require.resolve('../index')];
    require('../index')({ close: () => { closed = true; } }, { write: (s) => { written = s; } });
  } finally {
    catalyst.initialize = original;
  }
  assert.ok(closed);
  return JSON.parse(written);
}

test('company accounts may sign up (any letter case)', () => {
  assert.equal(run('ravi@example.com').status, 'success');
  assert.equal(run('Ravi@EXAMPLE.COM').status, 'success');
  assert.equal(run('ravi@example.com').user_details.role_identifier, 'App User');
});

test('outside accounts are rejected', () => {
  for (const email of ['someone@gmail.com', 'x@example.com.evil.com', 'x@evil-example.com', '', 'example.com']) {
    assert.equal(run(email).status, 'failure', email);
  }
});

// The exact request Catalyst sends (Authentication → Custom User Validation sample), parsed by the real SDK.
test('reads the real Catalyst sign-up request; a requested admin role is never granted', () => {
  const { UserManagement } = require('zcatalyst-sdk-node/lib/user-management/user-management');
  const sample = (email) => ({
    request_type: 'add_user',
    request_details: JSON.stringify({
      user_details: {
        email_id: email, first_name: 'Rowena', last_name: 'Simmons', org_id: '1026298298',
        role_details: { role_name: 'App Administrator', role_id: '2000000004073' },
      },
      auth_type: 'web',
    }),
  });
  const runReal = (email) => {
    const args = sample(email);
    const original = catalyst.initialize;
    catalyst.initialize = () => ({ userManagement: () => ({ getSignupValidationRequest: (bio) => UserManagement.prototype.getSignupValidationRequest.call({}, bio) }) });
    let written = '';
    try {
      delete require.cache[require.resolve('../index')];
      require('../index')({ close: () => {} }, { getArgument: (k) => args[k], write: (s) => { written = s; } });
    } finally {
      catalyst.initialize = original;
    }
    return JSON.parse(written);
  };
  const ok = runReal('r.simmons@example.com');
  assert.equal(ok.status, 'success');
  assert.equal(ok.user_details.email_id, 'r.simmons@example.com');
  assert.equal(ok.user_details.role_identifier, 'App User');
  assert.equal(runReal('r.simmons@zylker.com').status, 'failure');
});
