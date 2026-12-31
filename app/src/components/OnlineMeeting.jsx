import React, { useState } from 'react';

const EMAIL_RE = /^[^\s@'"<>]+@[^\s@'"<>]+\.[^\s@'"<>]+$/;

/**
 * "Is there already an online meeting?" — none, paste an existing link, or create a Zoho Meeting
 * with co-hosts (people in this booking) and external guests (e.g. the client).
 * value: { mode: 'NONE'|'EXISTING'|'ZOHO', link, cohosts: [emails], guests: [emails] }
 */
export default function OnlineMeeting({
  value, onChange, people, users,
}) {
  const [guest, setGuest] = useState('');
  const [guestError, setGuestError] = useState('');
  const set = (patch) => onChange({ ...value, ...patch });
  const nameOf = (email) => (users.find((u) => u.email === email) || {}).name || email;

  function addGuest() {
    const e = guest.trim().toLowerCase();
    if (!e) return;
    if (!EMAIL_RE.test(e)) { setGuestError('Enter a full email address'); return; }
    if (!value.guests.includes(e)) set({ guests: [...value.guests, e] });
    setGuest('');
    setGuestError('');
  }

  const options = [
    ['NONE', 'No online meeting'],
    ['EXISTING', 'Yes, I have a link'],
    ['ZOHO', 'No, create a Zoho Meeting'],
  ];

  return (
    <fieldset className="online">
      <legend>Is there already an online meeting for this?</legend>
      <div className="segmented">
        {options.map(([mode, label]) => (
          <label key={mode} className={value.mode === mode ? 'on' : ''}>
            <input type="radio" name="online" checked={value.mode === mode} onChange={() => set({ mode })} />
            {label}
          </label>
        ))}
      </div>

      {value.mode === 'EXISTING' && (
        <label className="online-field">
          Meeting link
          <input type="url" value={value.link} placeholder="https://meeting.zoho.in/…" onChange={(e) => set({ link: e.target.value })} />
          <span className="muted small">Shared with everyone in the Cliq message, email and calendar invite.</span>
        </label>
      )}

      {value.mode === 'ZOHO' && (
        <div className="online-zoho">
          <p className="muted small">You host the meeting. Everyone in this booking is invited; add co-hosts and outside guests below.</p>
          <div className="online-field">
            <span className="field-label">Co-hosts</span>
            {people.length ? (
              <div className="cohosts">
                {people.map((email) => (
                  <label key={email} className="check">
                    <input
                      type="checkbox"
                      checked={value.cohosts.includes(email)}
                      onChange={(e) => set({ cohosts: e.target.checked ? [...value.cohosts, email] : value.cohosts.filter((x) => x !== email) })}
                    />
                    {nameOf(email)}
                  </label>
                ))}
              </div>
            ) : <span className="muted small">Invite people first to choose co-hosts.</span>}
          </div>
          <div className="online-field">
            <span className="field-label">External guests</span>
            <div className="chips">
              {value.guests.map((g) => (
                <span key={g} className="chip">
                  {g}
                  <button type="button" aria-label={`Remove ${g}`} onClick={() => set({ guests: value.guests.filter((x) => x !== g) })}>×</button>
                </span>
              ))}
            </div>
            <div className="guest-add">
              <input
                type="email"
                value={guest}
                placeholder="client@company.com"
                onChange={(e) => setGuest(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addGuest(); } }}
              />
              <button type="button" className="secondary" onClick={addGuest}>Add guest</button>
            </div>
            {guestError && <span className="error small">{guestError}</span>}
            <span className="muted small">Guests join online only and don't count toward the room's people limit.</span>
          </div>
        </div>
      )}
    </fieldset>
  );
}
