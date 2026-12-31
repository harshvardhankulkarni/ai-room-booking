// Cron (daily 09:00 IST). Mondays: last week's report to admins. 1st of the month: last month's
// report (with a per-person CSV) to management. Uses Catalyst Mail (MAIL_FROM must be verified).
const fs = require('fs');
const os = require('os');
const path = require('path');
const catalyst = require('zcatalyst-sdk-node');
const { buildReport, toHtml, toCsv } = require('./report');

const istDate = (offsetDays = 0) => new Date(Date.now() + 330 * 60000 + offsetDays * 86400000).toISOString().slice(0, 10);
const list = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);
const workDays = () => list(process.env.WORK_DAYS || '1,2,3,4,5').map(Number);
// Working Saturdays of the month, e.g. "1,3,5"; none since October 2026 (unset, empty or "none").
const workingSaturdays = () => list(process.env.WORKING_SATURDAYS).map(Number).filter((n) => n >= 1 && n <= 5);
const isWorkingDay = (d) => workDays().includes(d.getUTCDay()) || (d.getUTCDay() === 6 && workingSaturdays().includes(Math.ceil(d.getUTCDate() / 7)));
const toMin = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

async function selectAll(app, table, where) {
  const out = [];
  let last = '0';
  for (;;) {
    const rows = ((await app.zcql().executeZCQLQuery(`SELECT * FROM ${table} WHERE ROWID > ${last}${where ? ` AND ${where}` : ''} ORDER BY ROWID LIMIT 300`)) || [])
      .map((r) => r[table]);
    out.push(...rows);
    if (rows.length < 300) return out;
    last = rows[rows.length - 1].ROWID;
  }
}

async function collect(app, from, to) {
  const range = `start_time >= '${from} 00:00:00' AND start_time <= '${to} 23:59:59'`;
  const [bookings, participants, rooms, orgUsers, holidays] = await Promise.all([
    selectAll(app, 'Bookings', range),
    selectAll(app, 'BookingParticipants', `status = 'CONFIRMED' AND ${range}`),
    selectAll(app, 'Rooms', ''),
    selectAll(app, 'OrgUsers', ''),
    selectAll(app, 'Holidays', ''),
  ]);
  const closed = new Set(holidays.map((h) => h.holiday_date));
  let open = 0;
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
    if (isWorkingDay(d) && !closed.has(d.toISOString().slice(0, 10))) open += 1;
  }
  const officeMinutes = toMin(process.env.OFFICE_END || '20:00') - toMin(process.env.OFFICE_START || '09:00');
  return buildReport({
    from,
    to,
    bookings,
    participants,
    rooms: rooms.filter((r) => String(r.is_active) === 'true' || bookings.some((b) => String(b.room_id) === String(r.ROWID))),
    users: new Map(orgUsers.map((u) => [String(u.email).toLowerCase(), { name: u.full_name, department: u.department }])),
    capacityMinutes: open * officeMinutes,
  });
}

// Admin emails: REPORT_ADMIN_EMAILS, or everyone with the App Administrator role.
async function adminEmails(app) {
  if (list(process.env.REPORT_ADMIN_EMAILS).length) return list(process.env.REPORT_ADMIN_EMAILS);
  const all = await app.userManagement().getAllUsers();
  return all.filter((u) => u.role_details && u.role_details.role_name === 'App Administrator').map((u) => u.email_id);
}

async function send(app, to, subject, html, attachment) {
  if (!to.length || !process.env.MAIL_FROM) return console.log(`report "${subject}" skipped: no recipients or MAIL_FROM`);
  const mail = { from_email: process.env.MAIL_FROM, to_email: to, subject, content: html, html_mode: true };
  if (attachment) {
    const file = path.join(os.tmpdir(), attachment.name);
    fs.writeFileSync(file, attachment.content);
    mail.attachments = [fs.createReadStream(file)];
  }
  await app.email().sendMail(mail);
  return console.log(`report "${subject}" sent to ${to.length}`);
}

const logo = () => {
  const base = String(process.env.APP_URL || '').replace(/\/(index\.html)?$/, '');
  return base ? `${base}/logo-email.png` : '';
};

async function run(app, today = istDate()) {
  const d = new Date(`${today}T00:00:00Z`);
  const sent = [];
  if (d.getUTCDay() === 1 || process.env.FORCE_REPORT === 'weekly') {
    const from = istDate(-7);
    const to = istDate(-1);
    const report = await collect(app, from, to);
    await send(app, await adminEmails(app), `Room usage: week of ${from}`, toHtml(report, 'Weekly room usage', logo()));
    sent.push('weekly');
  }
  if (today.endsWith('-01') || process.env.FORCE_REPORT === 'monthly') {
    const lastDay = istDate(-1);
    const from = `${lastDay.slice(0, 8)}01`;
    const report = await collect(app, from, lastDay);
    const to = list(process.env.REPORT_MANAGEMENT_EMAILS).length ? list(process.env.REPORT_MANAGEMENT_EMAILS) : await adminEmails(app);
    await send(app, to, `Room usage: ${from.slice(0, 7)}`, toHtml(report, `Monthly room usage ${from.slice(0, 7)}`, logo()),
      { name: `room-usage-${from.slice(0, 7)}.csv`, content: toCsv(report) });
    sent.push('monthly');
  }
  return sent;
}

module.exports = async (cronDetails, context) => {
  const app = require('./nosqlStore').dataBackend(catalyst.initialize(context));
  try {
    console.log('scheduled reports:', (await run(app)).join(', ') || 'nothing due today');
    context.closeWithSuccess();
  } catch (err) {
    console.error('scheduled reports failed', err && err.message);
    context.closeWithFailure();
  }
};
module.exports.run = run;
