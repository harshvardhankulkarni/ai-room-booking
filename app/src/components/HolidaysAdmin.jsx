import React, { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import Modal from './Modal.jsx';
import ConfirmDialog from './ConfirmDialog.jsx';
import { todayIST, prettyDate } from '../time.js';

const TEMPLATE = 'date,name\n2026-10-20,Diwali\n2026-11-05,Guru Nanak Jayanti\n2026-12-25,Christmas\n';
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n) => String(n).padStart(2, '0');

// Accepts 2026-10-20, 20-10-2026, 20/10/2026, 20.10.2026 and 20 Oct 2026 (as Excel often exports).
function toIso(raw) {
  const s = String(raw || '').trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) return `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
  m = /^(\d{1,2})[\s-]([A-Za-z]{3})[A-Za-z]*[\s-,]+(\d{4})$/.exec(s);
  if (m && MONTHS[m[2].toLowerCase()]) return `${m[3]}-${pad(MONTHS[m[2].toLowerCase()])}-${pad(m[1])}`;
  return null;
}
const validIso = (d) => d && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;

function splitLine(line) {
  const out = [];
  let cur = '';
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if ((ch === ',' || ch === ';' || ch === '\t') && !quoted) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out.map((c) => c.trim());
}

export function parseHolidays(text) {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length && /date/i.test(splitLine(lines[0])[0])) lines.shift();
  return lines.map((line) => {
    const [d, ...rest] = splitLine(line);
    const date = toIso(d);
    const name = rest.join(' ').trim();
    let problem = '';
    if (!date || !validIso(date)) problem = `Can't read the date "${d}"`;
    else if (!name) problem = 'Missing holiday name';
    return { date: date || d, name, problem };
  });
}

export default function HolidaysAdmin() {
  const [list, setList] = useState([]);
  const [date, setDate] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [preview, setPreview] = useState(null); // parsed rows
  const [removing, setRemoving] = useState(null);
  const fileRef = useRef(null);

  useEffect(() => { api('/admin/holidays').then(setList).catch((e) => setError(e.message)); }, []);
  useEffect(() => {
    if (!toast) return undefined;
    const id = setTimeout(() => setToast(''), 6000);
    return () => clearTimeout(id);
  }, [toast]);

  async function add(e) {
    e.preventDefault();
    setError('');
    try {
      setList(await api('/admin/holidays', { method: 'POST', body: { date, name } }));
      setToast(`${name} added.`);
      setDate('');
      setName('');
    } catch (err) {
      setError(err.message);
    }
  }

  function readFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setPreview(parseHolidays(String(reader.result || '')));
    reader.readAsText(file);
    fileRef.current.value = '';
  }

  const upcoming = list.filter((h) => h.date >= todayIST());
  const past = list.length - upcoming.length;

  return (
    <>
      <div className="section-bar">
        <div>
          <h2>Holidays</h2>
          <p className="muted small">Saturdays and Sundays are closed automatically. Add public and company holidays; nobody can book on them.</p>
        </div>
        <div className="bar-actions">
          <a className="button secondary" href={`data:text/csv;charset=utf-8,${encodeURIComponent(TEMPLATE)}`} download="holidays-template.csv">Download template</a>
          <button type="button" className="primary" onClick={() => fileRef.current.click()}>Upload holidays</button>
          <input ref={fileRef} type="file" accept=".csv,.txt,text/csv" hidden onChange={(e) => readFile(e.target.files[0])} />
        </div>
      </div>

      <form className="add-inline" onSubmit={add}>
        <label className="form-inline">Date<input type="date" value={date} min={todayIST()} onChange={(e) => setDate(e.target.value)} required /></label>
        <label className="form-inline grow">Holiday<input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Diwali" required /></label>
        <button type="submit" className="secondary">Add one holiday</button>
      </form>
      {error && <p className="error">{error}</p>}

      <div className="table-wrap">
      <table className="table">
        <thead><tr><th>Date</th><th>Holiday</th><th aria-label="Actions" /></tr></thead>
        <tbody>
          {upcoming.map((h) => (
            <tr key={h.id}>
              <td>{prettyDate(h.date)}</td><td>{h.name}</td>
              <td className="right"><button type="button" className="link" onClick={() => setRemoving(h)}>Remove</button></td>
            </tr>
          ))}
          {!upcoming.length && <tr><td colSpan={3} className="muted">No upcoming holidays. Upload your holiday list or add one above.</td></tr>}
        </tbody>
      </table>
      </div>
      {past > 0 && <p className="muted small">{past} past {past === 1 ? 'holiday is' : 'holidays are'} kept for reports.</p>}

      {preview && (
        <ImportPreview
          rows={preview}
          onClose={() => setPreview(null)}
          onImported={(res) => {
            setPreview(null);
            setList(res.holidays);
            setToast(`Imported ${res.added.length} ${res.added.length === 1 ? 'holiday' : 'holidays'}${res.skipped.length ? `, skipped ${res.skipped.length} (already added or invalid)` : ''}.`);
          }}
        />
      )}

      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.name}?`}
          confirmLabel="Remove holiday"
          danger
          onClose={() => setRemoving(null)}
          onConfirm={async () => {
            setList(await api(`/admin/holidays/${removing.id}`, { method: 'DELETE' }));
            setToast(`${removing.name} removed. ${prettyDate(removing.date)} can be booked again.`);
            setRemoving(null);
          }}
        >
          <p>{prettyDate(removing.date)} becomes a normal working day and rooms can be booked on it.</p>
        </ConfirmDialog>
      )}

      {toast && <div className="toast" role="status">{toast}</div>}
    </>
  );
}

function ImportPreview({ rows, onClose, onImported }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const good = rows.filter((r) => !r.problem);

  async function importNow() {
    setBusy(true);
    setError('');
    try {
      onImported(await api('/admin/holidays/import', { method: 'POST', body: { holidays: good.map(({ date, name }) => ({ date, name })) } }));
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }

  return (
    <Modal title="Check the holidays before importing" onClose={onClose}>
      <p className="muted small">
        {good.length} of {rows.length} {rows.length === 1 ? 'row' : 'rows'} can be imported. Dates that are already holidays are skipped automatically.
      </p>
      <div className="preview-wrap">
        <table className="table">
          <thead><tr><th>Date</th><th>Holiday</th><th>Status</th></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              // eslint-disable-next-line react/no-array-index-key
              <tr key={i} className={r.problem ? 'bad-row' : ''}>
                <td>{r.problem ? r.date : prettyDate(r.date)}</td><td>{r.name}</td>
                <td>{r.problem ? <span className="error">{r.problem}</span> : <span className="ok-text">Ready</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!rows.length && <p className="error">The file has no rows. Use the template: one holiday per line, date then name.</p>}
      {error && <p className="error">{error}</p>}
      <div className="actions">
        <button type="button" className="secondary" onClick={onClose}>Cancel</button>
        <button type="button" className="primary" disabled={busy || !good.length} onClick={importNow}>
          {busy ? 'Importing…' : `Import ${good.length} ${good.length === 1 ? 'holiday' : 'holidays'}`}
        </button>
      </div>
    </Modal>
  );
}
