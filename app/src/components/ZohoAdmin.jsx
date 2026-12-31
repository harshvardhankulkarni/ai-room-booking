import React, { useEffect, useState } from 'react';
import { api } from '../api.js';

// Admin → Zoho accounts: register the Zoho OAuth client so people can connect their own accounts.
export default function ZohoAdmin() {
  const [cfg, setCfg] = useState(null);
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api('/admin/zoho-oauth').then((c) => { setCfg(c); setClientId(c.client_id || ''); }).catch((e) => setError(e.message));
  }, []);
  if (!cfg) return <p className="muted">{error || 'Loading…'}</p>;

  async function save(e) {
    e.preventDefault();
    setError('');
    setSaved(false);
    try {
      const c = await api('/admin/zoho-oauth', { method: 'PUT', body: { client_id: clientId, client_secret: secret } });
      setCfg(c);
      setSecret('');
      setSaved(true);
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="card zoho-admin">
      <h2>Zoho accounts</h2>
      <p className="muted">
        Lets each person connect their own Zoho account, so their bookings go into their own Zoho Calendar and they host their own Zoho Meetings.
        People who don't connect keep using the shared connection.
      </p>
      <p className={cfg.configured ? 'success' : 'notice'}>{cfg.configured ? 'Set up. People can connect from My meetings.' : 'Not set up yet.'}</p>
      <ol className="steps">
        <li>Open <a href="https://api-console.zoho.in" target="_blank" rel="noreferrer">api-console.zoho.in</a> and choose <strong>Add Client → Server-based Applications</strong>.</li>
        <li>Client name: <em>Room Booking</em>. Homepage URL: this site.</li>
        <li>Authorized redirect URI (copy exactly):<code className="copy">{cfg.redirect_uri}</code></li>
        <li>Create, then paste the Client ID and Client Secret below.</li>
      </ol>
      <form className="form" onSubmit={save}>
        <label>
          Client ID
          <input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="1000.XXXXXXXX" required />
        </label>
        <label>
          Client Secret
          <input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={cfg.has_secret ? 'Saved. Leave blank to keep it' : 'Paste the client secret'} autoComplete="off" />
        </label>
        {error && <p className="error">{error}</p>}
        {saved && <p className="success">Saved.</p>}
        <div className="actions"><button type="submit" className="primary">Save</button></div>
      </form>
    </div>
  );
}
