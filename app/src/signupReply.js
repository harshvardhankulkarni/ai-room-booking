// What went wrong with a Catalyst sign-up, in words for the person signing up ('' = it worked).
// Catalyst often *resolves* with an error reply ({ status: 403, message }) instead of throwing,
// so both a thrown error and a returned reply are checked.
export const COMPANY_DOMAIN = 'example.com';

// Checks before anything is sent ('' = fine). The server (user_validation) checks the domain again.
export function signupFormProblem({ firstName, email }) {
  const clean = String(email || '').trim().toLowerCase();
  if (!String(firstName || '').trim()) return 'Enter your first name.';
  if (!/^[^@\s]+@[^@\s]+$/.test(clean)) return 'Enter your work email address.';
  if (clean.split('@')[1] !== COMPANY_DOMAIN) return `Use your @${COMPANY_DOMAIN} email address.`;
  return '';
}

export function signupProblem(reply) {
  if (!reply) return '';
  const status = Number(reply.status || reply.code || 0);
  const failed = reply instanceof Error || status >= 400 || reply.status === 'failure';
  if (!failed) return '';
  let body = '';
  try { body = JSON.stringify(reply); } catch (e) { body = ''; }
  const msg = `${reply.message || ''} ${body}`;
  if (/exist|already|duplicate/i.test(msg)) return 'This email already has an account. Sign in above, or use "Forgot Password?" there.';
  if (/cannot signup|not allowed|contact your administrator/i.test(msg) || status === 403) {
    return `Only @${COMPANY_DOMAIN} accounts can sign up. Check the email address.`;
  }
  if (/disabled|not.*enabled/i.test(msg)) return 'Self sign-up is switched off. Ask the administrator to enable Public Signup.';
  return 'Could not create the account. Check the details and try again.';
}
