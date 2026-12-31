import React, { useMemo, useState } from 'react';

// Pick people to invite from the organization directory. `value` is an array of emails.
export default function PeoplePicker({
  users, value, onChange, exclude, maxCoPartners,
}) {
  const [q, setQ] = useState('');
  const byEmail = useMemo(() => new Map(users.map((u) => [u.email, u])), [users]);
  const full = value.length >= maxCoPartners;

  const suggestions = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return [];
    return users
      .filter((u) => u.email !== exclude && !value.includes(u.email))
      .filter((u) => u.email.includes(needle) || u.name.toLowerCase().includes(needle))
      .slice(0, 8);
  }, [q, users, value, exclude]);

  const add = (email) => {
    if (full) return;
    onChange([...value, email]);
    setQ('');
  };

  return (
    <div className="picker">
      <div className="chips">
        {value.map((email) => (
          <span key={email} className="chip">
            {(byEmail.get(email) || {}).name || email}
            <button type="button" aria-label={`Remove ${email}`} onClick={() => onChange(value.filter((e) => e !== email))}>×</button>
          </span>
        ))}
      </div>
      <input
        type="text"
        value={q}
        disabled={full}
        placeholder={full ? 'Maximum people reached' : 'Search colleagues by name or email'}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (suggestions[0]) add(suggestions[0].email);
          }
        }}
      />
      {suggestions.length > 0 && (
        <ul className="suggestions">
          {suggestions.map((u) => (
            <li key={u.email}>
              <button type="button" onClick={() => add(u.email)}>
                <strong>{u.name}</strong>
                <span>{u.email}{u.department ? ` · ${u.department}` : ''}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
