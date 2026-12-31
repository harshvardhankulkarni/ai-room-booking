import React, { useEffect, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import Avatar from './Avatar.jsx';
import Modal from './Modal.jsx';
import ZohoAccount from './ZohoAccount.jsx';
import { hrefFor } from '../router.js';
import { api, signOut } from '../api.js';
import { inviteCount } from '../meetingState.js';
import { nowISTParts } from '../time.js';
import { useTheme } from '../theme.js';

// Page ids stay as in the addresses (/app/, /app/schedule, /app/meetings); the names are new.
const MAIN = [
  { id: 'today', label: 'Home', icon: 'today' },
  { id: 'schedule', label: 'Rooms', icon: 'schedule' },
  { id: 'meetings', label: 'Meetings', icon: 'meetings' },
  { id: 'reports', label: 'Reports', icon: 'reports', desktopOnly: true },
  { id: 'admin', label: 'Admin', icon: 'admin', admin: true, desktopOnly: true },
];

const initials = (name) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');

const THEME_OPTIONS = [
  { id: 'system', label: 'System' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];

// Sun / moon drawn like Icon.jsx (24×24, current text colour).
const SUN = 'M12 8a4 4 0 1 0 0 8 4 4 0 1 0 0-8M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4';
const MOON = 'M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5';
const ThemeIcon = ({ d }) => (
  <svg className="icon-svg" width={22} height={22} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d={d} />
  </svg>
);

// Theme: System · Light · Dark. One tab stop; arrow keys move and choose (radio group pattern).
function ThemeSwitch() {
  const [pref, setPref] = useTheme();
  const refs = useRef([]);
  const onKey = (e, i) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    let next = step === undefined ? null : (i + step + THEME_OPTIONS.length) % THEME_OPTIONS.length;
    if (e.key === 'Home') next = 0;
    if (e.key === 'End') next = THEME_OPTIONS.length - 1;
    if (next === null) return;
    e.preventDefault();
    setPref(THEME_OPTIONS[next].id);
    refs.current[next]?.focus();
  };
  return (
    <div className="theme-field">
      <span id="theme-label" className="theme-label">Theme</span>
      <div className="theme-switch" role="radiogroup" aria-labelledby="theme-label">
        {THEME_OPTIONS.map((o, i) => (
          <button
            key={o.id}
            ref={(el) => { refs.current[i] = el; }}
            type="button"
            role="radio"
            aria-checked={pref === o.id}
            tabIndex={pref === o.id ? 0 : -1}
            className="theme-option"
            onClick={() => setPref(o.id)}
            onKeyDown={(e) => onKey(e, i)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function Profile({ me, page, onClose }) {
  const links = [
    { id: 'reports', label: 'Reports' },
    ...(me.isAdmin ? [{ id: 'admin', label: 'Admin' }] : []),
    { id: 'help', label: 'Help' },
  ];
  return (
    <Modal title="Your profile" onClose={onClose}>
      <div className="profile-head">
        <Avatar name={me.name} email={me.email} size="lg" />
        <span>
          <strong>{me.name}</strong>
          <small>{me.email}{me.isAdmin ? ' · Administrator' : ''}</small>
        </span>
      </div>
      <ZohoAccount me={me} />
      <ThemeSwitch />
      <nav className="profile-links" aria-label="More pages">
        {links.map((l) => (
          <a key={l.id} href={hrefFor(l.id)} className="profile-link" aria-current={l.id === page ? 'page' : undefined} onClick={onClose}>
            <Icon name={l.id} />
            <span>{l.label}</span>
          </a>
        ))}
        <button type="button" className="profile-link" onClick={signOut}>
          <Icon name="signout" />
          <span>Sign out</span>
        </button>
      </nav>
    </Modal>
  );
}

// Meetings I've been invited to and not answered; refreshed with the page's other data and once a minute.
function useInvites(me) {
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = () => {
      if (document.visibilityState !== 'visible') return;
      api('/bookings/me').then((list) => { if (alive) setN(inviteCount(list, me, nowISTParts())); }).catch(() => {});
    };
    load();
    const id = setInterval(load, 60000);
    window.addEventListener('bookings:changed', load);
    document.addEventListener('visibilitychange', load);
    return () => {
      alive = false;
      clearInterval(id);
      window.removeEventListener('bookings:changed', load);
      document.removeEventListener('visibilitychange', load);
    };
  }, [me.email]);
  return n;
}

function InviteBadge({ id, n }) {
  if (id !== 'meetings' || !n) return null;
  return <span className="count-pill nav-count" aria-label={`${n} waiting for your answer`}>{n}</span>;
}

// The frame around every page: white side bar on wide screens; top bar + bottom bar on phones.
export default function Shell({
  me, page, onBook, children,
}) {
  // Coming back from connecting Zoho (?zoho=connected / ?zoho_error=…): show the result in the profile.
  const [profileOpen, setProfileOpen] = useState(() => /[?&]zoho(_error)?=/.test(window.location.search));
  const items = MAIN.filter((t) => !t.admin || me.isAdmin);
  const waiting = useInvites(me);
  const current = (id) => (id === page ? 'page' : undefined);
  const [themePref, setPref, shownTheme] = useTheme();
  const nextPref = { system: 'light', light: 'dark', dark: 'system' }[themePref] || 'light'; // cycle: System → Light → Dark
  const shownPage = useRef(page);
  useEffect(() => {
    if (shownPage.current !== page) setProfileOpen(false);
    shownPage.current = page;
  }, [page]);

  return (
    <div className="shell">
      <a className="skip" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById('main').focus(); }}>Skip to content</a>
      <aside className="side" aria-label="Room Booking">
        <a className="side-brand" href={hrefFor('today')}>
          <img src="/app/logo.jpeg" alt="Room Booking" />
          <span>Room Booking</span>
        </a>
        <button type="button" className="primary side-book" onClick={onBook}>
          <Icon name="plus" size={20} />
          Book a room
        </button>
        <nav className="side-nav" aria-label="Main">
          {items.map((t) => (
            <a key={t.id} href={hrefFor(t.id)} className="side-link" aria-current={current(t.id)}>
              <Icon name={t.icon} />
              <span>{t.label}</span>
              <InviteBadge id={t.id} n={waiting} />
            </a>
          ))}
        </nav>
        <div className="side-foot">
          <div className="side-foot-row">
            <a href={hrefFor('help')} className="side-link" aria-current={current('help')}>
              <Icon name="help" />
              <span>Help</span>
            </a>
            <button type="button" className="theme-toggle" onClick={() => setPref(nextPref)} aria-label={`Theme: ${themePref}. Switch to ${nextPref}`} title={`Theme: ${themePref}. Click for ${nextPref}`}>
              <ThemeIcon d={shownTheme === 'dark' ? SUN : MOON} />
            </button>
          </div>
          <button type="button" className="side-user" onClick={() => setProfileOpen(true)} aria-haspopup="dialog">
            <Avatar name={me.name} email={me.email} />
            <span className="side-user-text">
              <strong>{me.name}</strong>
              <small>{me.isAdmin ? 'Administrator' : 'Profile and Zoho account'}</small>
            </span>
          </button>
        </div>
      </aside>

      <header className="phone-top">
        <a href={hrefFor('today')} className="phone-brand"><img src="/app/logo.jpeg" alt="Room Booking" /></a>
        <button type="button" className="phone-avatar" onClick={() => setProfileOpen(true)} aria-haspopup="dialog" aria-label={`${initials(me.name)}, your profile`}>
          <Avatar name={me.name} email={me.email} />
        </button>
      </header>

      <main id="main" className="main" tabIndex={-1}>{children}</main>

      <nav className="phone-bar" aria-label="Main">
        {items.filter((t) => !t.desktopOnly).slice(0, 2).map((t) => (
          <a key={t.id} href={hrefFor(t.id)} className="phone-link" aria-current={current(t.id)}>
            <Icon name={t.icon} />
            <span>{t.label}</span>
          </a>
        ))}
        <button type="button" className="phone-link phone-book" onClick={onBook}>
          <span className="phone-book-dot" aria-hidden="true"><Icon name="plus" /></span>
          <span>Book</span>
        </button>
        {items.filter((t) => t.id === 'meetings').map((t) => (
          <a key={t.id} href={hrefFor(t.id)} className="phone-link" aria-current={current(t.id)}>
            <Icon name={t.icon} />
            <span>{t.label}</span>
            <InviteBadge id={t.id} n={waiting} />
          </a>
        ))}
      </nav>

      {profileOpen && <Profile me={me} page={page} onClose={() => setProfileOpen(false)} />}
    </div>
  );
}
