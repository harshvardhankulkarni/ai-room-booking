// All booking times are wall-clock IST ("YYYY-MM-DD HH:mm:ss"); the office is in India,
// so we never convert to UTC and avoid server-timezone bugs.
const IST_OFFSET_MS = 330 * 60000;
const pad = (n) => String(n).padStart(2, '0');

function toMinutes(hhmm) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(hhmm));
  if (!m) return NaN;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  return h > 23 || mi > 59 ? NaN : h * 60 + mi;
}

const fromMinutes = (min) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;

function isValidDate(d) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(d))) return false;
  const dt = new Date(`${d}T00:00:00Z`);
  return !Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === d;
}

const stamp = (date, minutes) => `${date} ${fromMinutes(minutes)}:00`;
const normalizeStamp = (s) => String(s || '').slice(0, 19);

function nowIST(nowMs = Date.now()) {
  const iso = new Date(nowMs + IST_OFFSET_MS).toISOString();
  const date = iso.slice(0, 10);
  const minutes = Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16));
  return { date, minutes, stamp: `${date} ${iso.slice(11, 19)}` };
}

// Shift an IST stamp by N minutes (treats the stamp as a UTC clock purely for arithmetic).
function addMinutes(istStamp, mins) {
  const d = new Date(`${normalizeStamp(istStamp).replace(' ', 'T')}Z`);
  return new Date(d.getTime() + mins * 60000).toISOString().slice(0, 19).replace('T', ' ');
}

function daysBetween(fromDate, toDate) {
  return Math.round((new Date(`${toDate}T00:00:00Z`) - new Date(`${fromDate}T00:00:00Z`)) / 86400000);
}

function eachDate(fromDate, toDate) {
  const out = [];
  for (let d = new Date(`${fromDate}T00:00:00Z`); d <= new Date(`${toDate}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
    out.push({ date: d.toISOString().slice(0, 10), weekday: d.getUTCDay() });
  }
  return out;
}

// One lock key per 15-min slot: "{roomId}_{YYYYMMDD}_{HHmm}".
function slotKeys(roomId, date, startMin, endMin, slot = 15) {
  const keys = [];
  for (let m = startMin; m < endMin; m += slot) {
    keys.push(`${roomId}_${date.replace(/-/g, '')}_${fromMinutes(m).replace(':', '')}`);
  }
  return keys;
}

/** Office open that weekday? Mon–Fri (WORK_DAYS) plus the configured Saturdays of the month (e.g. 1st, 3rd, 5th). */
function isWorkingDay(date, workDays, workingSaturdays) {
  const d = new Date(`${date}T00:00:00Z`);
  const weekday = d.getUTCDay();
  if (workDays.includes(weekday)) return true;
  return weekday === 6 && workingSaturdays.includes(Math.ceil(d.getUTCDate() / 7));
}

module.exports = {
  isWorkingDay,
  toMinutes, fromMinutes, isValidDate, stamp, normalizeStamp, nowIST, addMinutes, daysBetween, eachDate, slotKeys,
};
