import React, { useState } from 'react';
import Modal from './Modal.jsx';

// Replaces window.confirm: says exactly what will happen, then runs onConfirm (async) with a busy state.
export default function ConfirmDialog({
  title, children, confirmLabel, danger = false, onConfirm, onClose,
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function go() {
    setBusy(true);
    setError('');
    try {
      await onConfirm();
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }

  return (
    <Modal title={title} onClose={busy ? () => {} : onClose}>
      <div className="confirm-body">{children}</div>
      {error && <p className="error">{error}</p>}
      <div className="actions">
        <button type="button" className="secondary" onClick={onClose} disabled={busy}>Keep it</button>
        <button type="button" className={danger ? 'solid-danger' : 'primary'} onClick={go} disabled={busy}>
          {busy ? 'Working…' : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
