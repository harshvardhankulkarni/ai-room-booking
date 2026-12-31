import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';

/**
 * Client name with Zoho CRM lookup. Picking an Account links the meeting to it (logged in CRM);
 * typing a name that isn't in CRM still works (e.g. a new prospect).
 */
export default function ClientPicker({ value, account, onChange }) {
  const [results, setResults] = useState([]);
  const [crmOn, setCrmOn] = useState(null);
  const [open, setOpen] = useState(false);
  const timer = useRef(null);

  useEffect(() => {
    clearTimeout(timer.current);
    if (account || value.trim().length < 2) {
      setResults([]);
      return undefined;
    }
    timer.current = setTimeout(() => {
      api(`/crm/accounts?q=${encodeURIComponent(value.trim())}`)
        .then((r) => { setCrmOn(r.enabled); setResults(r.accounts || []); setOpen(true); })
        .catch(() => setCrmOn(false));
    }, 300);
    return () => clearTimeout(timer.current);
  }, [value, account]);

  return (
    <div className="picker">
      <input
        type="text"
        value={value}
        maxLength={150}
        required
        placeholder={crmOn === false ? 'Company or client you are meeting' : 'Search Zoho CRM accounts or type a name'}
        onChange={(e) => onChange(e.target.value, null)}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
      />
      {account && <span className="crm-tag">✓ Linked to Zoho CRM account</span>}
      {crmOn && !account && value.trim().length >= 2 && !results.length && (
        <span className="muted small">Not found in CRM: will be saved as typed.</span>
      )}
      {open && results.length > 0 && (
        <ul className="suggestions">
          {results.map((a) => (
            <li key={a.id}>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { onChange(a.name, a); setOpen(false); }}>
                <strong>{a.name}</strong>
                <span>{a.city || 'Zoho CRM account'}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
