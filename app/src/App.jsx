import React, {
  Suspense, lazy, useEffect, useState,
} from 'react';
import { api, signOut, SignInRequired } from './api.js';
import SignIn from './components/SignIn.jsx';
import Shell from './components/Shell.jsx';
import StatusPage from './components/StatusPage.jsx';
import BookFlow from './components/BookFlow.jsx';
import {
  parseRoute, legacyTarget, navigate, go, ROOT,
} from './router.js';

// Each page is its own bundle, loaded when it is first opened.
const PAGES = {
  today: lazy(() => import('./pages/Today.jsx')),
  schedule: lazy(() => import('./pages/BookPage.jsx')),
  meetings: lazy(() => import('./pages/MyBookings.jsx')),
  reports: lazy(() => import('./pages/Reports.jsx')),
  admin: lazy(() => import('./pages/Admin.jsx')),
  help: lazy(() => import('./pages/Help.jsx')),
};
const TITLES = {
  today: 'Home', schedule: 'Rooms', meetings: 'Meetings', reports: 'Reports', admin: 'Admin', help: 'Help', notFound: 'Page not found', noAccess: 'No access',
};

// The address bar never shows "index.html" (Catalyst sends people there after sign-in), and
// old "#" links (#mine, #/meetings?id=1) are moved to the clean address.
function tidyAddress() {
  const { pathname, search, hash } = window.location;
  const moved = legacyTarget(hash);
  if (moved) window.history.replaceState(null, '', moved);
  else if (/index\.html$/.test(pathname)) window.history.replaceState(null, '', `${pathname.replace(/index\.html$/, '')}${search}${hash}`);
}
const currentRoute = () => parseRoute(window.location.pathname, window.location.search);

export default function App() {
  const [me, setMe] = useState(null);
  const [users, setUsers] = useState([]);
  const [error, setError] = useState('');
  const [needSignIn, setNeedSignIn] = useState(false);
  const [route, setRoute] = useState(() => { tidyAddress(); return currentRoute(); });
  const [booking, setBooking] = useState(false); // the global "Book a room"
  const [bookedNote, setBookedNote] = useState('');
  const [startup, setStartup] = useState(null); // why the app couldn't start: offline / unavailable / notCompany / error
  useEffect(() => {
    if (!bookedNote) return undefined;
    const id = setTimeout(() => setBookedNote(''), 6000);
    return () => clearTimeout(id);
  }, [bookedNote]);

  useEffect(() => {
    const onAuth = () => setNeedSignIn(true);
    window.addEventListener('auth:required', onAuth);
    api('/me')
      .then((u) => {
        sessionStorage.removeItem('signed_out');
        setMe(u);
        return api('/users');
      })
      .then(setUsers)
      .catch((e) => {
        if (e instanceof SignInRequired) return;
        setError(e.message);
        if (e.offline) setStartup(navigator.onLine === false ? 'offline' : 'unavailable'); // device offline vs server unreachable
        else if (e.status === 503) setStartup('unavailable');
        else if (e.status === 403 && e.data && e.data.code === 'NOT_COMPANY_ACCOUNT') setStartup('notCompany');
        else setStartup('error');
      });
    return () => window.removeEventListener('auth:required', onAuth);
  }, []);

  // Links inside the app change the page without reloading; Back and Forward follow the address.
  useEffect(() => {
    const show = () => {
      tidyAddress();
      setRoute(currentRoute());
      window.scrollTo(0, 0);
    };
    const onClick = (e) => {
      const a = e.target.closest && e.target.closest('a[href]');
      if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (a.target || a.hasAttribute('download') || a.origin !== window.location.origin || !a.pathname.startsWith(ROOT)) return;
      if (/\.[a-z0-9]+$/i.test(a.pathname) && !/index\.html$/.test(a.pathname)) return; // files (CSV, images)
      e.preventDefault();
      if (`${a.pathname}${a.search}` !== `${window.location.pathname}${window.location.search}`) go(`${a.pathname}${a.search}`);
    };
    window.addEventListener('popstate', show);
    window.addEventListener('route', show);
    window.addEventListener('hashchange', show);
    document.addEventListener('click', onClick);
    return () => {
      window.removeEventListener('popstate', show);
      window.removeEventListener('route', show);
      window.removeEventListener('hashchange', show);
      document.removeEventListener('click', onClick);
    };
  }, []);

  const page = route.page === 'admin' && me && !me.isAdmin ? 'noAccess' : route.page;
  useEffect(() => { document.title = `${TITLES[page] || 'Room Booking'} · Room Booking`; }, [page]);

  if (needSignIn) return <SignIn signedOut={sessionStorage.getItem('signed_out') === '1'} />;

  if (startup) {
    const retry = { label: 'Try again', onClick: () => window.location.reload() };
    const out = { label: 'Sign out', onClick: signOut };
    return <StatusPage kind={startup} detail={startup === 'error' ? error : ''} actions={startup === 'notCompany' ? [out] : [retry, out]} />;
  }
  if (!me) {
    return (
      <div className="center-msg" role="status">
        <img src="/app/logo.jpeg" alt="Room Booking" className="splash-logo" />
        <p className="muted">Loading…</p>
      </div>
    );
  }

  const goHome = { label: 'Go to Home', onClick: () => navigate('today') };
  const goMine = { label: 'Meetings', onClick: () => navigate('meetings') };
  const Page = PAGES[page];

  return (
    <Shell me={me} page={page} onBook={() => setBooking(true)}>
      <Suspense fallback={<p className="muted page-loading" role="status">Loading…</p>}>
        {Page && <Page key={page} me={me} users={users} route={route} />}
      </Suspense>
      {page === 'notFound' && <StatusPage kind="notFound" detail={`Address: ${ROOT}${route.path.slice(1)}`} actions={[goHome, goMine]} />}
      {page === 'noAccess' && <StatusPage kind="noAccess" actions={[goHome, goMine]} />}
      {booking && (
        <BookFlow
          me={me}
          users={users}
          onClose={() => setBooking(false)}
          onBooked={(msg) => {
            setBooking(false);
            setBookedNote(msg || 'Room booked.');
            window.dispatchEvent(new Event('bookings:changed'));
          }}
        />
      )}
      {bookedNote && <div className="toast" role="status">{bookedNote}</div>}
    </Shell>
  );
}
