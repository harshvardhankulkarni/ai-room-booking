import React, { useEffect } from 'react';

// One full-page message for every situation where the normal screen can't be shown:
// page not found, no access, not a company account, service unavailable, offline, crash.
const KINDS = {
  notFound: {
    code: '404',
    title: 'Page not found',
    text: "This page doesn't exist in Room Booking. The link may be old or mistyped.",
  },
  noAccess: {
    code: '403',
    title: 'No access to this page',
    text: 'This page is for administrators. Ask an admin if you need something changed here.',
  },
  notCompany: {
    code: '403',
    title: 'Use your company account',
    text: 'Room Booking is only for @example.com accounts. Sign out, then sign in with your work account.',
  },
  unavailable: {
    code: '503',
    title: "Room Booking can't load right now",
    text: "We can't reach the booking data at the moment. Your bookings are safe; please try again in a minute.",
  },
  offline: {
    code: 'Offline',
    title: "You're offline",
    text: 'Check your internet connection. This page reloads by itself when you are back online.',
  },
  crashed: {
    code: 'Error',
    title: 'Something went wrong on this page',
    text: 'Reload to continue. If it happens again, tell the administrator what you were doing.',
  },
  error: {
    code: 'Error',
    title: "Room Booking couldn't start",
    text: 'Reload to try again.',
  },
};

export default function StatusPage({
  kind = 'error', detail = '', actions = [], children,
}) {
  const k = KINDS[kind] || KINDS.error;
  useEffect(() => {
    if (kind !== 'offline') return undefined;
    const back = () => window.location.reload();
    window.addEventListener('online', back);
    return () => window.removeEventListener('online', back);
  }, [kind]);
  return (
    <div className="status-page" role="alert">
      <div className="status-card">
        <img src="/app/logo.jpeg" alt="Room Booking" className="status-logo" />
        <p className="status-code">{k.code}</p>
        <h1>{k.title}</h1>
        <p className="status-text">{k.text}</p>
        {detail && <p className="status-detail">{detail}</p>}
        {children}
        {actions.length > 0 && (
          <div className="status-actions">
            {actions.map((a, i) => (
              <button key={a.label} type="button" className={i === 0 ? 'primary' : 'secondary'} onClick={a.onClick}>{a.label}</button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
