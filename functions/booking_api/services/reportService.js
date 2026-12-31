const cfg = require('../lib/config');
const { badRequest } = require('../lib/errors');
const { esc, selectAll } = require('../lib/db');
const {
  isValidDate, nowIST, daysBetween, eachDate, toMinutes, isWorkingDay,
} = require('../lib/time');
const { listRooms } = require('./roomService');
const { listActiveUsers } = require('./userService');

/**
 * Time spent in conference rooms. Every participant (organizer or co-partner) of a CONFIRMED
 * meeting that has already ended is credited the full meeting duration.
 */
async function timeSpent(app, user, { from, to, department } = {}) {
  if (!isValidDate(from) || !isValidDate(to) || from > to) throw badRequest('Invalid date range');
  if (daysBetween(from, to) > 366) throw badRequest('Date range cannot exceed one year');

  const now = nowIST().stamp;
  const scope = user.isAdmin ? '' : ` AND user_email = '${esc(user.email)}'`;
  const range = `start_time >= '${from} 00:00:00' AND start_time <= '${to} 23:59:59' AND end_time <= '${now}'`;
  const [participantRows, allRooms, users] = await Promise.all([
    selectAll(app, 'BookingParticipants', `status = 'CONFIRMED' AND ${range}${scope}`),
    listRooms(app, { includeDeleted: true }),
    listActiveUsers(app),
  ]);
  // Unanswered invitations don't count; declined ones are already excluded by status.
  const rows = participantRows.filter((p) => !p.response || p.response === 'ACCEPTED');
  const rooms = allRooms.filter((x) => !x.is_deleted || rows.some((p) => String(p.room_id) === String(x.id)));
  const directory = new Map(users.map((u) => [u.email, u]));

  const byUser = new Map();
  for (const p of rows) {
    const email = p.user_email;
    if (!byUser.has(email)) {
      const d = directory.get(email) || {};
      byUser.set(email, {
        email,
        name: d.name || p.user_name || email,
        department: d.department || '',
        meetings: 0,
        total_minutes: 0,
        organizer_minutes: 0,
        copartner_minutes: 0,
        internal_minutes: 0,
        client_minutes: 0,
        rooms: {},
      });
    }
    const u = byUser.get(email);
    const mins = Number(p.duration_minutes) || 0;
    u.meetings += 1;
    u.total_minutes += mins;
    if (p.role === 'ORGANIZER') u.organizer_minutes += mins;
    else u.copartner_minutes += mins;
    if (p.meeting_type === 'CLIENT') u.client_minutes += mins;
    else u.internal_minutes += mins;
    u.rooms[p.room_id] = (u.rooms[p.room_id] || 0) + mins;
  }

  let usersOut = [...byUser.values()];
  if (department) usersOut = usersOut.filter((u) => u.department === department);
  usersOut.sort((a, b) => b.total_minutes - a.total_minutes);

  const result = {
    from,
    to,
    rooms: rooms.map((r) => ({ id: r.id, name: r.name })),
    users: usersOut,
    departments: [...new Set(users.map((u) => u.department).filter(Boolean))].sort(),
  };

  if (user.isAdmin) {
    // Room utilization uses unique meeting time (not multiplied by headcount).
    const bookings = await selectAll(app, 'Bookings', `status = 'CONFIRMED' AND ${range}`);
    const workDays = eachDate(from, to).filter((d) => isWorkingDay(d.date, cfg.WORK_DAYS, cfg.WORKING_SATURDAYS)).length;
    const capacity = workDays * (toMinutes(cfg.OFFICE_END) - toMinutes(cfg.OFFICE_START));
    // Client meetings grouped by client name (case-insensitive), unique meeting time.
    const clients = new Map();
    for (const b of bookings.filter((x) => x.meeting_type === 'CLIENT')) {
      const key = String(b.client_name || '').trim().toLowerCase();
      if (!clients.has(key)) clients.set(key, { client_name: String(b.client_name || '').trim(), meetings: 0, minutes: 0 });
      const c = clients.get(key);
      c.meetings += 1;
      c.minutes += Number(b.duration_minutes) || 0;
    }
    result.clients = [...clients.values()].sort((a, b) => b.minutes - a.minutes);
    result.utilization = rooms.map((r) => {
      const mine = bookings.filter((b) => String(b.room_id) === String(r.id));
      const booked = mine.reduce((s, b) => s + (Number(b.duration_minutes) || 0), 0);
      return {
        room_id: r.id,
        name: r.name,
        meetings: mine.length,
        booked_minutes: booked,
        available_minutes: capacity,
        utilization_pct: capacity ? Math.round((booked / capacity) * 1000) / 10 : 0,
      };
    });
  }
  return result;
}

// A leading = + - @ would run as a formula when the file is opened in a spreadsheet.
const csvCell = (v) => {
  const s = String(v ?? '').replace(/^(?=[=+\-@\t\r])/, "'");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const hours = (m) => (m / 60).toFixed(2);

function toCsv(report) {
  const header = ['Name', 'Email', 'Department', 'Meetings', 'Total Hours', 'As Organizer (h)', 'As Co-partner (h)',
    'Internal (h)', 'Client (h)', ...report.rooms.map((r) => `${r.name} (h)`)];
  const lines = report.users.map((u) => [
    u.name, u.email, u.department, u.meetings, hours(u.total_minutes), hours(u.organizer_minutes), hours(u.copartner_minutes),
    hours(u.internal_minutes || 0), hours(u.client_minutes || 0),
    ...report.rooms.map((r) => hours(u.rooms[r.id] || 0)),
  ]);
  return [header, ...lines].map((row) => row.map(csvCell).join(',')).join('\n');
}

module.exports = { timeSpent, toCsv };
