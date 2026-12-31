const { nowIST, addMinutes } = require('../lib/time');

// Next Mon–Fri after today (IST), so tests never land on a closed weekend day.
function nextWorkday(offsetDays = 1) {
  let d = addMinutes(nowIST().stamp, offsetDays * 24 * 60).slice(0, 10);
  while ([0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay())) d = addMinutes(`${d} 00:00:00`, 24 * 60).slice(0, 10);
  return d;
}

module.exports = { nextWorkday };
