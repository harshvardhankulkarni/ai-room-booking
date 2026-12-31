import React, { useEffect, useState } from 'react';
import {
  COMPANY_DOMAIN, isDemo, mountSignIn, signIn, signUp, zohoSignIn,
} from '../api.js';

// First visit: people create their own account (no admin needed), then sign in.
function CreateAccount({ onBack, onZoho }) {
  const [form, setForm] = useState({ firstName: '', lastName: '', email: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sentTo, setSentTo] = useState('');
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { email } = await signUp(form);
      setSentTo(email);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  if (sentTo) {
    return (
      <div className="signup-done" role="status">
        <span className="signup-done-icon" aria-hidden="true">✓</span>
        <h2>Check your inbox</h2>
        <p>We sent a link to <strong>{sentTo}</strong>. Open it to set your password, then come back and sign in.</p>
        <p className="small muted">No email after a few minutes? Check spam, or try again.</p>
        <button type="button" className="primary signin-btn" onClick={onBack}>Back to sign in</button>
      </div>
    );
  }
  return (
    <form className="signup" onSubmit={submit} noValidate>
      <h2>Create your account</h2>
      {onZoho && (
        <>
          <p className="small muted">Fastest: use the Zoho account you already sign in to Zoho with. No new password.</p>
          <button type="button" className="zoho-btn" onClick={() => { if (!onZoho()) setError('The Zoho option is still loading. Try again in a moment.'); }}>
            Sign up with Zoho
          </button>
          <div className="or-divider"><span>or create one with your email</span></div>
        </>
      )}
      {!onZoho && <p className="small muted">Use your @{COMPANY_DOMAIN} email. We'll email you a link to set your password.</p>}
      <div className="signup-names">
        <label>First name<input value={form.firstName} onChange={set('firstName')} autoComplete="given-name" required /></label>
        <label>Last name<input value={form.lastName} onChange={set('lastName')} autoComplete="family-name" /></label>
      </div>
      <label>Work email<input type="email" value={form.email} onChange={set('email')} autoComplete="email" placeholder={`name@${COMPANY_DOMAIN}`} required /></label>
      {error && <p className="error">{error}</p>}
      <button type="submit" className="primary signin-btn" disabled={busy}>{busy ? 'Creating…' : 'Create account'}</button>
    </form>
  );
}

const LOGIN_ID = 'loginDivElementId';

// Demo only: forget the shared sample data (same key as mock.js) and start fresh.
const resetDemo = () => {
  localStorage.removeItem('rb_demo_state_v1');
  window.location.reload();
};

const DEMO_USERS = [
  { email: 'alex@example.com', name: 'Alex Morgan', role: 'Admin: sees all reports and manages rooms' },
  { email: 'ravi@example.com', name: 'Ravi Kumar', role: 'Employee: books rooms, sees own reports' },
];

// Shown when nobody is signed in (first visit or after signing out).
export default function SignIn({ signedOut }) {
  // Real app: Catalyst draws its login form (Native Catalyst Authentication, embedded) in LOGIN_ID.
  const [embedded, setEmbedded] = useState(true);
  const [mode, setMode] = useState('signin'); // 'signin' | 'signup': one form at a time
  useEffect(() => {
    if (!isDemo) setEmbedded(mountSignIn(LOGIN_ID));
  }, []);

  return (
    <div className="signin">
      <div className="signin-card">
        <img src="/app/logo.jpeg" alt="Room Booking" className="signin-logo" />
        <h1>Room Booking</h1>
        {mode === 'signin' && <p className="muted">{signedOut ? 'You are signed out.' : 'Book meeting rooms.'} Sign in with your company account.</p>}
        {/* Kept mounted while creating an account, so switching back doesn't reload the form. */}
        {!isDemo && <div id={LOGIN_ID} className="signin-embed" hidden={mode !== 'signin'} />}
        {!isDemo && !embedded && mode === 'signin' && (
          <button type="button" className="primary signin-btn" onClick={() => signIn()}>Sign in</button>
        )}
        {isDemo && mode === 'signin' && (
          <div className="demo-users">
            <p className="small muted">Demo mode: choose who to sign in as.</p>
            {DEMO_USERS.map((u) => (
              <button key={u.email} type="button" className="demo-user" onClick={() => signIn(u.email)}>
                <strong>{u.name}</strong>
                <span>{u.role}</span>
              </button>
            ))}
          </div>
        )}
        {mode === 'signup' && <CreateAccount onBack={() => setMode('signin')} onZoho={!isDemo && embedded ? () => zohoSignIn(LOGIN_ID) : null} />}
        <p className="signup-ask">
          {mode === 'signin' ? 'New here? ' : 'Already have an account? '}
          <button type="button" className="link" onClick={() => setMode(mode === 'signin' ? 'signup' : 'signin')}>
            {mode === 'signin' ? 'Create your account' : 'Sign in'}
          </button>
        </p>
        <p className="small muted signin-foot">Only @{COMPANY_DOMAIN} accounts can sign in.</p>
        {isDemo && <button type="button" className="link small" onClick={resetDemo}>Reset demo data</button>}
      </div>
    </div>
  );
}
