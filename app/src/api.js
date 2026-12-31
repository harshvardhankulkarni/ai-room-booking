import { COMPANY_DOMAIN, signupFormProblem, signupProblem } from './signupReply.js';

const BASE = '/server/booking_api';
export const isDemo = import.meta.env.VITE_MOCK === '1';

function csrfHeader() {
  const m = document.cookie.match(/(?:^|;\s*)ZD_CSRF_TOKEN=([^;]+)/);
  return m ? { 'X-ZCSRF-TOKEN': `zd_csrparam=${m[1]}` } : {};
}

// Raised when the session is missing or expired; the app then shows the sign-in page.
export class SignInRequired extends Error {}

export async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(BASE + path, {
      method,
      credentials: 'include',
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(method !== 'GET' ? csrfHeader() : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    // Never reached the server: no network (or the browser blocked it).
    const err = new Error(navigator.onLine === false ? "You're offline." : "Can't reach Room Booking. Check your connection and try again.");
    err.offline = true;
    throw err;
  }
  if (res.status === 401) {
    window.dispatchEvent(new Event('auth:required'));
    throw new SignInRequired('Please sign in');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.data = data; // e.g. { suggestions: [...] } on a 409 conflict
    throw err;
  }
  return data;
}

export const reportCsvUrl = (params) => `${BASE}/reports/time-spent.csv?${new URLSearchParams(params)}`;

// Where Catalyst sends people after they sign in.
export const APP_HOME = '/app/';

// Embedded Catalyst login: the sign-in form is drawn inside the element with this id.
// Returns false when the Catalyst Web SDK isn't available (then use the hosted page).
export function mountSignIn(elementId) {
  const auth = window.catalyst && window.catalyst.auth;
  if (!auth || typeof auth.signIn !== 'function') return false;
  auth.signIn(elementId, { service_url: APP_HOME, css_url: '/app/embedded-signin.css' });
  fitSignInFrame(elementId);
  return true;
}

// "Continue with Zoho": the same Zoho option the Catalyst sign-in form shows ("Sign in using Zoho").
// With Public Signup on, someone's first Zoho sign-in creates their account (user_validation still
// limits it to the company domain), so this one flow is both sign-in and sign-up.
// Returns false when the Catalyst form isn't loaded yet.
export function zohoSignIn(elementId) {
  try {
    const frame = document.querySelector(`#${elementId} iframe`);
    const win = frame && frame.contentWindow;
    const el = frame && frame.contentDocument && frame.contentDocument.querySelector('.zoho_fed');
    if (!el) return false;
    const value = el.getAttribute('value');
    if (value && win && typeof win.createandSubmitOpenIDForm === 'function') win.createandSubmitOpenIDForm(String(value));
    else el.click();
    return true;
  } catch (e) {
    return false;
  }
}

// The Catalyst form lives in a same-origin iframe whose height changes per step (email, password,
// errors). Size the box to the form so there is never an inner scrollbar or empty space.
function fitSignInFrame(elementId) {
  const box = document.getElementById(elementId);
  if (!box) return;
  let watcher;
  const fit = (frame) => {
    try {
      const doc = frame.contentDocument;
      if (!doc || !doc.body) return;
      const resize = () => {
        const content = doc.querySelector('.signin_container') || doc.body;
        const h = Math.ceil(content.getBoundingClientRect().height);
        if (h > 40) box.style.height = `${h + 8}px`;
      };
      resize();
      if (watcher) watcher.disconnect();
      watcher = new ResizeObserver(resize);
      watcher.observe(doc.body);
      [...doc.body.querySelectorAll('.signin_container')].forEach((el) => watcher.observe(el));
    } catch (e) {
      // Cross-origin (should not happen): keep the CSS height.
    }
  };
  const attach = () => {
    const frame = box.querySelector('iframe');
    if (!frame) return false;
    frame.setAttribute('scrolling', 'no');
    frame.setAttribute('title', 'Sign in');
    frame.addEventListener('load', () => fit(frame));
    fit(frame);
    return true;
  };
  if (attach()) return;
  const wait = new MutationObserver(() => { if (attach()) wait.disconnect(); });
  wait.observe(box, { childList: true, subtree: true });
}

// Self sign-up: anyone with a company email creates their own account; no admin step.
// Catalyst emails them a link to set a password. The user_validation function (Custom User
// Validation) refuses other domains on the server, and gives new accounts the App User role.
export { COMPANY_DOMAIN };
export async function signUp({ firstName, lastName, email }) {
  const clean = String(email || '').trim().toLowerCase();
  const wrong = signupFormProblem({ firstName, email });
  if (wrong) throw new Error(wrong);
  if (isDemo) return { email: clean };
  const auth = window.catalyst && window.catalyst.auth;
  if (!auth || typeof auth.signUp !== 'function') throw new Error('Sign-up is not available right now. Please try again in a minute.');
  let reply;
  try {
    reply = await auth.signUp({
      first_name: firstName.trim(), last_name: lastName.trim(), email_id: clean, platform_type: 'web', redirect_url: window.location.origin + APP_HOME,
    });
  } catch (e) {
    reply = e instanceof Error ? e : Object.assign(new Error((e && e.message) || 'failed'), e);
  }
  const problem = signupProblem(reply);
  if (problem) throw new Error(problem);
  return { email: clean };
}

// Fallback sign-in (Catalyst hosted login page). In demo mode, pick a sample user instead.
export function signIn(demoEmail) {
  if (isDemo) {
    sessionStorage.setItem('demo_user', demoEmail);
    window.location.href = '/app/';
    return;
  }
  window.location.href = '/__catalyst/auth/login';
}

export function signOut() {
  if (isDemo) {
    sessionStorage.removeItem('demo_user');
    sessionStorage.setItem('signed_out', '1');
    window.location.reload();
    return;
  }
  sessionStorage.setItem('signed_out', '1');
  if (window.catalyst && window.catalyst.auth) window.catalyst.auth.signOut(window.location.pathname);
  else window.location.reload();
}
