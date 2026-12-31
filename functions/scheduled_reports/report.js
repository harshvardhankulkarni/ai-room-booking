// Pure report builder for the scheduled emails (weekly to admins, monthly to management).
const norm = (s) => String(s || '').slice(0, 19);
const mins = (stamp) => Number(norm(stamp).slice(11, 13)) * 60 + Number(norm(stamp).slice(14, 16));
const hours = (m) => Math.round((m / 60) * 10) / 10;

/**
 * bookings: Bookings rows in range (any status); participants: CONFIRMED BookingParticipants rows in range;
 * rooms: [{ROWID,name}]; users: Map(email → {name, department}); capacityMinutes: open minutes per room in range.
 */
function buildReport({
  from, to, bookings, participants, rooms, users, capacityMinutes,
}) {
  const used = bookings.filter((b) => b.status === 'CONFIRMED');
  const minutesOf = (b) => Number(b.duration_minutes) || 0;
  const sum = (list) => list.reduce((s, b) => s + minutesOf(b), 0);

  const roomRows = rooms.map((r) => {
    const mine = used.filter((b) => String(b.room_id) === String(r.ROWID));
    return {
      name: r.name, meetings: mine.length, hours: hours(sum(mine)), utilization: capacityMinutes ? Math.round((sum(mine) / capacityMinutes) * 1000) / 10 : 0,
    };
  });

  const people = new Map();
  // Unanswered invitations don't count (declined ones are already excluded by status).
  for (const p of participants.filter((x) => !x.response || x.response === 'ACCEPTED')) {
    const u = people.get(p.user_email) || {
      email: p.user_email, name: (users.get(p.user_email) || {}).name || p.user_name || p.user_email, department: (users.get(p.user_email) || {}).department || '', meetings: 0, minutes: 0, client: 0, internal: 0, noShows: 0,
    };
    u.meetings += 1;
    u.minutes += Number(p.duration_minutes) || 0;
    if (p.meeting_type === 'CLIENT') u.client += Number(p.duration_minutes) || 0;
    else u.internal += Number(p.duration_minutes) || 0;
    people.set(p.user_email, u);
  }
  const released = bookings.filter((b) => b.status === 'RELEASED');
  const noShowBy = new Map();
  for (const b of released) noShowBy.set(b.organizer_email, (noShowBy.get(b.organizer_email) || 0) + 1);
  for (const [email, n] of noShowBy) {
    const u = people.get(email) || {
      email, name: (users.get(email) || {}).name || email, department: (users.get(email) || {}).department || '', meetings: 0, minutes: 0, client: 0, internal: 0, noShows: 0,
    };
    u.noShows = n;
    people.set(email, u);
  }

  const clients = new Map();
  for (const b of used.filter((x) => x.meeting_type === 'CLIENT')) {
    const key = String(b.client_name || '').trim().toLowerCase();
    const c = clients.get(key) || { client: String(b.client_name || '').trim(), meetings: 0, minutes: 0 };
    c.meetings += 1;
    c.minutes += minutesOf(b);
    clients.set(key, c);
  }

  const everyone = [...people.values()].sort((a, b) => b.minutes - a.minutes);
  return {
    from,
    to,
    totals: {
      meetings: used.length,
      roomHours: hours(sum(used)),
      clientHours: hours(sum(used.filter((b) => b.meeting_type === 'CLIENT'))),
      internalHours: hours(sum(used.filter((b) => b.meeting_type !== 'CLIENT'))),
      cancelled: bookings.filter((b) => b.status === 'CANCELLED').length,
      noShows: released.length,
      busiestHour: busiestHour(used),
    },
    rooms: roomRows,
    topUsers: everyone.slice(0, 10).map((u) => ({ ...u, hours: hours(u.minutes) })),
    noShows: [...noShowBy].map(([email, count]) => ({ email, name: (users.get(email) || {}).name || email, count })).sort((a, b) => b.count - a.count),
    clients: [...clients.values()].sort((a, b) => b.minutes - a.minutes).map((c) => ({ ...c, hours: hours(c.minutes) })),
    people: everyone,
  };
}

function busiestHour(bookings) {
  const counts = new Map();
  for (const b of bookings) {
    for (let m = mins(b.start_time); m < mins(b.end_time); m += 60) {
      const h = Math.floor(m / 60);
      counts.set(h, (counts.get(h) || 0) + 1);
    }
  }
  const [best] = [...counts].sort((a, b) => b[1] - a[1]);
  return best ? `${String(best[0]).padStart(2, '0')}:00–${String(best[0] + 1).padStart(2, '0')}:00` : '';
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const table = (head, rows) => `<table style="border-collapse:collapse;margin:8px 0 16px">${
  `<tr>${head.map((h) => `<th style="text-align:left;padding:4px 12px 4px 0;color:#667085;border-bottom:1px solid #e3e6eb">${esc(h)}</th>`).join('')}</tr>`}${
  rows.map((r) => `<tr>${r.map((c) => `<td style="padding:4px 12px 4px 0;border-bottom:1px solid #f0f1f3">${esc(c)}</td>`).join('')}</tr>`).join('')}</table>`;

function toHtml(report, title, logoUrl) {
  const t = report.totals;
  return '<div style="font-family:Segoe UI,Arial,sans-serif;color:#231f20;max-width:680px">'
    + `${logoUrl ? `<p><img src="${esc(logoUrl)}" alt="Room Booking" width="140"></p>` : ''}`
    + `<div style="border-top:3px solid #0094ac;padding-top:12px"><h2 style="margin:0 0 4px">${esc(title)}</h2>`
    + `<p style="color:#667085;margin:0 0 12px">${esc(report.from)} to ${esc(report.to)}</p>`
    + table(['Meetings', 'Room hours', 'Client h', 'Internal h', 'Cancelled', 'No-shows', 'Busiest hour'],
      [[t.meetings, t.roomHours, t.clientHours, t.internalHours, t.cancelled, t.noShows, t.busiestHour || '-']])
    + '<h3>Rooms</h3>'
    + table(['Room', 'Meetings', 'Hours', 'Utilization'], report.rooms.map((r) => [r.name, r.meetings, r.hours, `${r.utilization}%`]))
    + '<h3>Top users</h3>'
    + table(['Name', 'Department', 'Meetings', 'Hours'], report.topUsers.map((u) => [u.name, u.department, u.meetings, u.hours]))
    + (report.clients.length ? `<h3>Client meetings</h3>${table(['Client', 'Meetings', 'Hours'], report.clients.map((c) => [c.client, c.meetings, c.hours]))}` : '')
    + (report.noShows.length ? `<h3>No-shows (booked but not confirmed)</h3>${table(['Organizer', 'Count'], report.noShows.map((n) => [n.name, n.count]))}` : '')
    + '<p style="color:#667085;font-size:12px">Room Booking · automatic report</p></div></div>';
}

function toCsv(report) {
  // A leading = + - @ would run as a formula when the file is opened in a spreadsheet.
  const cell = (v) => {
    const s = String(v ?? '').replace(/^(?=[=+\-@\t\r])/, "'");
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = [['Name', 'Email', 'Department', 'Meetings', 'Hours', 'Client hours', 'Internal hours', 'No-shows']]
    .concat(report.people.map((u) => [u.name, u.email, u.department, u.meetings, hours(u.minutes), hours(u.client), hours(u.internal), u.noShows]));
  return `﻿${rows.map((r) => r.map(cell).join(',')).join('\n')}`;
}

module.exports = {
  buildReport, toHtml, toCsv, busiestHour,
};
