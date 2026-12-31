import React, { useState } from 'react';
import { isDemo } from '../api.js';

// A person's Zoho profile photo, over their initials. The initials (the existing `.avatar` circle) are
// always rendered, so the size never changes; the photo fades in on top once it has loaded and is
// dropped on any error (no photo → the API answers 404). The photo is decorative (alt=""): the name is
// always shown next to it.
//   <Avatar name="Ravi Kumar" email="ravi@example.com" />          36px, like .avatar
//   <Avatar name={me.name} email={me.email} size="lg" />            48px, like .avatar-lg
//   <Avatar name={p.name} email={p.email} size={24} />              any pixel size
const PHOTO_URL = '/server/booking_api/users/photo?email=';

// Emails whose photo failed in this page session: don't ask again on every re-render / re-mount.
const missing = new Set();

const initialsOf = (name, email) => {
  const words = String(name || email || '?').split(/[\s@._-]+/).filter(Boolean);
  return words.slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
};

// Keyed by email, so a different person never inherits the previous one's loaded / failed state.
export default function Avatar(props) {
  const key = String(props.email || '').trim().toLowerCase();
  return <PersonAvatar key={key} emailKey={key} {...props} />;
}

function PersonAvatar({ name, email, emailKey: key, size, className = '' }) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(() => missing.has(key));
  // Demo mode fakes fetch() only; an <img> would reach the dev server, so show initials there.
  const tryPhoto = Boolean(key) && !isDemo && !failed;
  const px = typeof size === 'number' ? size : null;
  const style = {
    position: 'relative',
    overflow: 'hidden',
    ...(px ? { width: px, height: px, fontSize: Math.max(10, Math.round(px * 0.36)) } : {}),
  };
  return (
    <span className={['avatar', size === 'lg' ? 'avatar-lg' : '', className].filter(Boolean).join(' ')} style={style} aria-hidden="true">
      {initialsOf(name, email)}
      {tryPhoto && (
        <img
          src={PHOTO_URL + encodeURIComponent(key)}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onLoad={() => setLoaded(true)}
          onError={() => { missing.add(key); setFailed(true); }}
          style={{
            position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover',
            borderRadius: 'inherit', opacity: loaded ? 1 : 0, transition: 'opacity 150ms ease-out',
          }}
        />
      )}
    </span>
  );
}
