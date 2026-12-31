import test from 'node:test';
import assert from 'node:assert/strict';
import { signupProblem } from '../src/signupReply.js';

test('Catalyst refusing the sign-up (a 403 reply, not a thrown error) is a problem', () => {
  const reply = { status: 403, content: {}, message: 'You cannot signup to this application. Kindly contact your administrator.' };
  assert.match(signupProblem(reply), /example\.com/);
});
test('an existing account points to sign in / forgot password', () => {
  assert.match(signupProblem({ status: 400, message: 'User already exists' }), /already has an account/);
  assert.match(signupProblem(new Error('USER_ALREADY_EXISTS')), /already has an account/);
});
test('a successful reply is not a problem', () => {
  assert.equal(signupProblem({ status: 200, content: { email_id: 'a@example.com' } }), '');
  assert.equal(signupProblem(undefined), '');
});
test('any other failure gets a plain retry message', () => {
  assert.match(signupProblem({ status: 500, message: 'Internal' }), /Could not create the account/);
});

import { signupFormProblem } from '../src/signupReply.js';
test('form check: real company addresses pass (including letters like s), others are explained', () => {
  const f = (firstName, email) => signupFormProblem({ firstName, lastName: '', email });
  assert.equal(f('Asha', 'asha.rao@example.com'), '');
  assert.equal(f('Maya', ' maya.iyer@EXAMPLE.COM '), '');
  assert.match(f('', 'a@example.com'), /first name/);
  assert.match(f('A', 'not an email'), /work email/);
  assert.match(f('A', 'a b@example.com'), /work email/);
  assert.match(f('A', 'a@gmail.com'), /@example\.com/);
});

test('Catalyst duplicate-email reply (409 DUPLICATE_VALUE, live wording) points to sign in', () => {
  const live = { status: 'failure', data: { message: 'Duplicate value for Email ID. Please give a different value', error_code: 'DUPLICATE_VALUE' } };
  assert.match(signupProblem({ status: 409, content: live }), /already has an account/);
  assert.match(signupProblem({ status: 409, ...live }), /already has an account/);
});
