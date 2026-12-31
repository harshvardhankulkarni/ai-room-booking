import React, { useEffect, useState } from 'react';
import { api } from '../api.js';

// "Connect my Zoho account": with it, a person's bookings go into their own Zoho Calendar (they are
// the organizer) and they host their own Zoho Meetings; invitations come from them.
// Shown in the profile (top-right on phones, bottom of the side bar on desktop). Coming back from Zoho, ?zoho=connected or ?zoho_error=… is shown once.
export default function ZohoAccount({ me }) {
  const [state, setState] = useState(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get('zoho') === 'connected') return { ok: true, text: 'Your Zoho account is connected. New bookings go into your own calendar, and invitations come from you.' };
    if (q.get('zoho_error')) return { ok: false, text: q.get('zoho_error') };
    return null;
  });

  useEffect(() => {
    if (new URLSearchParams(window.location.search).has('zoho') || new URLSearchParams(window.location.search).has('zoho_error')) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.hash}`);
    }
    api('/me/zoho').then(setState).catch(() => setState(null));
  }, []);

  async function connect() {
    setBusy(true);
    try {
      const { url } = await api('/me/zoho/connect', { method: 'POST' });
      window.location.href = url;
    } catch (e) {
      setNote({ ok: false, text: e.message });
      setBusy(false);
    }
  }
  async function disconnect() {
    setBusy(true);
    try {
      setState(await api('/me/zoho', { method: 'DELETE' }));
      setNote({ ok: true, text: 'Disconnected. New bookings use the shared Room Booking account in Zoho.' });
    } catch (e) {
      setNote({ ok: false, text: e.message });
    } finally {
      setBusy(false);
    }
  }

  if (!state) return null;
  const message = note && <p className={note.ok ? 'success' : 'error'}>{note.text}</p>;
  // Not set up yet: nothing to connect. (Admins see the set-up steps in Admin → Zoho accounts.)
  if (!state.available) return message;
  if (state.connected && state.needs_reconnect) {
    return (
      <div className="zoho-card">
        {message}
        <div className="zoho-row">
          <span>
            <strong>Reconnect your Zoho account.</strong>{' '}
            <span className="muted small">One click: it adds permission to show &quot;In a meeting&quot; as your Cliq status while you&apos;re in a booked meeting.</span>
          </span>
          <button type="button" className="primary" disabled={busy} onClick={connect}>{busy ? 'Opening Zoho…' : 'Reconnect'}</button>
        </div>
      </div>
    );
  }
  if (state.connected) {
    return (
      <div className="zoho-card connected">
        {message}
        <div className="zoho-row">
          <span><strong>Zoho account connected.</strong> <span className="muted small">Your bookings go into your Zoho Calendar, you host your Zoho Meetings, and Cliq shows &quot;In a meeting&quot; while you&apos;re in one.</span></span>
          <button type="button" className="link" disabled={busy} onClick={disconnect}>Disconnect</button>
        </div>
      </div>
    );
  }
  return (
    <div className="zoho-card">
      {message}
      <div className="zoho-row">
        <span>
          <strong>Send invitations as yourself.</strong>{' '}
          <span className="muted small">Connect your Zoho account once: your bookings go into your own calendar, you host your own Zoho Meetings, and Cliq shows &quot;In a meeting&quot; while you&apos;re in one.</span>
        </span>
        <button type="button" className="primary" disabled={busy} onClick={connect}>{busy ? 'Opening Zoho…' : 'Connect my Zoho account'}</button>
      </div>
    </div>
  );
}
