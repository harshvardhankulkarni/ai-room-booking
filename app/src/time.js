const pad = (n) => String(n).padStart(2, '0');

export const toMin = (hhmm) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
export const fromMin = (min) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;

export function todayIST() {
  return new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
}

export function shiftDate(date, days) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function prettyDate(date) {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-GB', {
    weekday: 'short', day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC',
  });
}

export const hours = (min) => `${(min / 60).toFixed(1)} h`;

export function durationLabel(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return [h ? `${h} h` : '', m ? `${m} min` : ''].filter(Boolean).join(' ');
}

// First bookable slot start for `date`, given server "now" in IST.
export function firstOpenMinute(date, now, slot) {
  if (!now || date > now.date) return -1;
  if (date < now.date) return Infinity;
  return Math.floor(now.minutes / slot) * slot;
}

// Now in IST, as the API reports it: { date: 'YYYY-MM-DD', minutes since midnight }.
export function nowISTParts() {
  const iso = new Date(Date.now() + 330 * 60000).toISOString();
  return { date: iso.slice(0, 10), minutes: Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16)) };
}
