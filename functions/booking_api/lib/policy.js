// Organization booking policy that admins manage at runtime: holidays and fair-use limits.
const cfg = require('./config');
const { badRequest } = require('./errors');
const {
  esc, selectAll, table, isDuplicateError, sqlId,
} = require('./db');
const {
  isValidDate, nowIST, addMinutes, eachDate, isWorkingDay,
} = require('./time');

const CACHE_MS = 60000;
let cache = { at: 0, holidays: new Map(), settings: {} };

// Limits: 0 = unlimited. Admins are never limited.
const DEFAULT_SETTINGS = {
  max_hours_per_week: Number(process.env.MAX_HOURS_PER_WEEK || 0),
  max_future_bookings: Number(process.env.MAX_FUTURE_BOOKINGS || 0),
};
const LIMIT_KEYS = Object.keys(DEFAULT_SETTINGS);

async function load(app) {
  if (Date.now() - cache.at < CACHE_MS) return cache;
  const [hol, set] = await Promise.all([selectAll(app, 'Holidays'), selectAll(app, 'Settings')]);
  cache = {
    at: Date.now(),
    holidays: new Map(hol.map((h) => [h.holiday_date, { id: h.ROWID, date: h.holiday_date, name: h.name }])),
    settings: Object.fromEntries(set.map((s) => [s.setting_key, s.value])),
  };
  return cache;
}
const invalidate = () => { cache.at = 0; };

async function getLimits(app) {
  const { settings } = await load(app);
  const out = {};
  for (const k of LIMIT_KEYS) out[k] = settings[k] !== undefined ? Number(settings[k]) : DEFAULT_SETTINGS[k];
  return out;
}

async function setLimits(app, body) {
  const rows = await selectAll(app, 'Settings');
  for (const k of LIMIT_KEYS) {
    if (body[k] === undefined) continue;
    const v = Number(body[k]);
    if (!Number.isInteger(v) || v < 0 || v > 1000) throw badRequest(`${k} must be a whole number 0–1000 (0 = no limit)`);
    const row = rows.find((r) => r.setting_key === k);
    if (row) await table(app, 'Settings').updateRow({ ROWID: row.ROWID, value: String(v) });
    else await table(app, 'Settings').insertRow({ setting_key: k, value: String(v) });
  }
  invalidate();
  return getLimits(app);
}

async function listHolidays(app) {
  const { holidays } = await load(app);
  return [...holidays.values()].sort((a, b) => a.date.localeCompare(b.date));
}

async function addHoliday(app, body) {
  const date = String(body.date || '');
  const name = String(body.name || '').trim();
  if (!isValidDate(date)) throw badRequest('Invalid date');
  if (!name) throw badRequest('Holiday name is required');
  try {
    await table(app, 'Holidays').insertRow({ holiday_date: date, name: name.slice(0, 100) });
  } catch (e) {
    if (isDuplicateError(e)) throw badRequest(`${date} is already a holiday`);
    throw e;
  }
  invalidate();
  return listHolidays(app);
}

/**
 * Bulk import (CSV upload). Each row { date: 'YYYY-MM-DD', name }. Invalid rows and dates that are
 * already holidays are skipped and reported, the rest are added.
 */
async function importHolidays(app, rows) {
  if (!Array.isArray(rows) || !rows.length) throw badRequest('No holidays to import');
  if (rows.length > 366) throw badRequest('At most 366 holidays per import');
  const existing = new Set((await listHolidays(app)).map((h) => h.date));
  const added = [];
  const skipped = [];
  for (const r of rows) {
    const date = String((r && r.date) || '').trim();
    const name = String((r && r.name) || '').trim().slice(0, 100);
    if (!isValidDate(date)) { skipped.push({ date, name, reason: 'Invalid date' }); continue; }
    if (!name) { skipped.push({ date, name, reason: 'Missing name' }); continue; }
    if (existing.has(date)) { skipped.push({ date, name, reason: 'Already a holiday' }); continue; }
    try {
      await table(app, 'Holidays').insertRow({ holiday_date: date, name });
      existing.add(date);
      added.push({ date, name });
    } catch (e) {
      if (!isDuplicateError(e)) throw e;
      skipped.push({ date, name, reason: 'Already a holiday' });
    }
  }
  invalidate();
  return { added, skipped, holidays: await listHolidays(app) };
}

async function removeHoliday(app, id) {
  await table(app, 'Holidays').deleteRow(sqlId(id));
  invalidate();
  return listHolidays(app);
}

/** null if the office is open that day, otherwise the reason. */
async function closedReason(app, date) {
  const { holidays } = await load(app);
  if (holidays.has(date)) return `Holiday: ${holidays.get(date).name}`;
  if (!isWorkingDay(date, cfg.WORK_DAYS, cfg.WORKING_SATURDAYS)) {
    return new Date(`${date}T00:00:00Z`).getUTCDay() === 6 ? 'Office closed (non-working Saturday)' : 'Office closed (weekend)';
  }
  return null;
}

async function assertWorkingDay(app, date) {
  const reason = await closedReason(app, date);
  if (reason) {
    const pretty = new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', {
      weekday: 'short', day: '2-digit', month: 'short', timeZone: 'UTC',
    });
    throw badRequest(`Can't book on ${pretty}. ${reason}.`);
  }
}

// ISO week (Mon–Sun) containing `date`.
function weekRange(date) {
  const d = new Date(`${date}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  const monday = addMinutes(`${date} 00:00:00`, -back * 24 * 60).slice(0, 10);
  return [monday, addMinutes(`${monday} 00:00:00`, 6 * 24 * 60).slice(0, 10)];
}

/** Fair use: cap upcoming bookings and booked hours per week for an organizer. */
async function assertWithinLimits(app, user, date, minutes, excludeBookingId = '') {
  if (user.isAdmin) return;
  const limits = await getLimits(app);
  const mine = (where) => selectAll(app, 'Bookings', `organizer_email = '${esc(user.email)}' AND status = 'CONFIRMED' AND ${where}`);
  const other = (b) => String(b.ROWID) !== String(excludeBookingId);

  if (limits.max_future_bookings > 0) {
    const upcoming = (await mine(`end_time > '${nowIST().stamp}'`)).filter(other);
    if (upcoming.length + 1 > limits.max_future_bookings) {
      throw badRequest(`You already have ${upcoming.length} upcoming bookings (limit ${limits.max_future_bookings}). Cancel one or ask an admin.`);
    }
  }
  if (limits.max_hours_per_week > 0) {
    const [from, to] = weekRange(date);
    const week = (await mine(`start_time >= '${from} 00:00:00' AND start_time <= '${to} 23:59:59'`)).filter(other);
    const used = week.reduce((s, b) => s + (Number(b.duration_minutes) || 0), 0);
    if (used + minutes > limits.max_hours_per_week * 60) {
      const left = Math.max(0, limits.max_hours_per_week * 60 - used);
      throw badRequest(`Weekly limit is ${limits.max_hours_per_week} h of room time; you have ${Math.floor(left / 60)} h ${left % 60} min left for the week of ${from}.`);
    }
  }
}

/** Working days from `date` (inclusive), skipping weekends and holidays. */
async function workingDays(app, fromDate, toDate) {
  const out = [];
  for (const d of eachDate(fromDate, toDate)) {
    if (!(await closedReason(app, d.date))) out.push(d.date);
  }
  return out;
}

module.exports = {
  getLimits, setLimits, listHolidays, addHoliday, removeHoliday, importHolidays, closedReason, assertWorkingDay,
  assertWithinLimits, workingDays, weekRange, invalidate,
};
