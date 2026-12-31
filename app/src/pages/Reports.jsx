import React, { useEffect, useState } from 'react';
import { api, reportCsvUrl } from '../api.js';
import { todayIST, shiftDate, hours } from '../time.js';
import PageBand from '../components/PageBand.jsx';

function presets() {
  const today = todayIST();
  const d = new Date(`${today}T00:00:00Z`);
  const weekStart = shiftDate(today, -((d.getUTCDay() + 6) % 7));
  const monthStart = `${today.slice(0, 8)}01`;
  const lastMonthEnd = shiftDate(monthStart, -1);
  return {
    'This week': [weekStart, today],
    'This month': [monthStart, today],
    'Last month': [`${lastMonthEnd.slice(0, 8)}01`, lastMonthEnd],
    'Last 90 days': [shiftDate(today, -89), today],
  };
}

export default function Reports({ me }) {
  const ranges = presets();
  const [[from, to], setRange] = useState(ranges['This month']);
  const [department, setDepartment] = useState('');
  const [report, setReport] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    setReport(null);
    const params = new URLSearchParams({ from, to, ...(department ? { department } : {}) });
    api(`/reports/time-spent?${params}`).then(setReport).catch((e) => setError(e.message));
  }, [from, to, department]);

  const mine = report && report.users.find((u) => u.email === me.email);

  return (
    <section>
      <PageBand title="Room time" subtitle="Reports">
        <div className="band-tools">
          <div className="quick">
            {Object.entries(ranges).map(([label, r]) => (
              <button key={label} type="button" className={r[0] === from && r[1] === to ? 'chip-btn on' : 'chip-btn'} onClick={() => setRange(r)}>{label}</button>
            ))}
          </div>
          <div className="date-nav">
            <input type="date" aria-label="From" value={from} max={to} onChange={(e) => e.target.value && setRange([e.target.value, to])} />
            <span className="band-sep">to</span>
            <input type="date" aria-label="To" value={to} min={from} onChange={(e) => e.target.value && setRange([from, e.target.value])} />
          </div>
        </div>
      </PageBand>
      <div className="page">
      <p className="muted small">Finished meetings only. The host and every attendee who accepted each get the full meeting time.</p>
      {error && <p className="error">{error}</p>}
      {!report && !error && <p className="muted">Loading…</p>}

      {report && (
        <>
          <h2>Your time</h2>
          <div className="stats">
            <Stat label="My room time" value={hours(mine ? mine.total_minutes : 0)} />
            <Stat label="My meetings" value={mine ? mine.meetings : 0} />
            <Stat label="As host" value={hours(mine ? mine.organizer_minutes : 0)} />
            <Stat label="As attendee" value={hours(mine ? mine.copartner_minutes : 0)} />
            <Stat label="Internal meetings" value={hours(mine ? mine.internal_minutes : 0)} />
            <Stat label="Client meetings" value={hours(mine ? mine.client_minutes : 0)} />
          </div>

          {me.isAdmin && (
            <>
              <h2>Room use</h2>
              <p className="muted small">Utilisation is booked time as a share of office hours on working days in this period.</p>
              <div className="table-wrap">
              <table className="table cards-on-phone">
                <thead><tr><th>Room</th><th>Meetings</th><th>Booked</th><th>Utilisation</th></tr></thead>
                <tbody>
                  {report.utilization.map((r) => (
                    <tr key={r.room_id}>
                      <td className="card-title">{r.name}</td><td data-label="Meetings">{r.meetings}</td><td data-label="Booked">{hours(r.booked_minutes)}</td><td data-label="Utilisation" className="num"><span className="util"><span className="util-bar" aria-hidden="true"><i style={{ width: `${Math.min(100, Number(r.utilization_pct) || 0)}%` }} /></span>{r.utilization_pct}%</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>

              <h2>Client meetings</h2>
              <div className="table-wrap">
              <table className="table cards-on-phone">
                <thead><tr><th>Client</th><th>Meetings</th><th>Room time</th></tr></thead>
                <tbody>
                  {report.clients.map((c) => (
                    <tr key={c.client_name.toLowerCase()}><td className="card-title">{c.client_name}</td><td data-label="Meetings">{c.meetings}</td><td data-label="Room time">{hours(c.minutes)}</td></tr>
                  ))}
                  {!report.clients.length && <tr><td colSpan={3} className="muted">No client meetings in this period.</td></tr>}
                </tbody>
              </table>
              </div>

              <div className="section-head">
                <h2>All users</h2>
                <select aria-label="Department" value={department} onChange={(e) => setDepartment(e.target.value)}>
                  <option value="">All departments</option>
                  {report.departments.map((d) => <option key={d} value={d}>{d}</option>)}
                </select>
                <a className="button secondary" href={reportCsvUrl({ from, to, ...(department ? { department } : {}) })}>Download CSV</a>
              </div>
              <div className="table-wrap">
                <table className="table cards-on-phone wide">
                  <thead>
                    <tr>
                      <th>Name</th><th>Department</th><th>Meetings</th><th>Total</th><th>As host</th><th>As attendee</th>
                      <th>Internal</th><th>Client</th>
                      {report.rooms.map((r) => <th key={r.id}>{r.name}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {report.users.map((u) => (
                      <tr key={u.email}>
                        <td className="card-title" title={u.email}>{u.name}</td>
                        <td data-label="Department">{u.department}</td>
                        <td data-label="Meetings">{u.meetings}</td>
                        <td data-label="Total"><strong>{hours(u.total_minutes)}</strong></td>
                        <td data-label="As host">{hours(u.organizer_minutes)}</td>
                        <td data-label="As attendee">{hours(u.copartner_minutes)}</td>
                        <td data-label="Internal">{hours(u.internal_minutes)}</td>
                        <td data-label="Client">{hours(u.client_minutes)}</td>
                        {report.rooms.map((r) => <td key={r.id} data-label={r.name}>{hours(u.rooms[r.id] || 0)}</td>)}
                      </tr>
                    ))}
                    {!report.users.length && <tr><td colSpan={8 + report.rooms.length} className="muted">No finished meetings in this period.</td></tr>}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}
      </div>
    </section>
  );
}

function Stat({ label, value }) {
  return (
    <div className="stat">
      <div className="stat-value">{value}</div>
      <div className="stat-label">{label}</div>
    </div>
  );
}
