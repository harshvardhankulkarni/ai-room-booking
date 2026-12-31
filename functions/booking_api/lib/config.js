const num = (v, d) => (v === undefined || v === '' ? d : Number(v));
const list = (v, d) => (v || d).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

module.exports = {
  SLOT_MINUTES: 15,
  MIN_DURATION: num(process.env.MIN_DURATION_MINUTES, 15),
  MAX_DURATION: num(process.env.MAX_DURATION_MINUTES, 120),
  MAX_ADVANCE_DAYS: num(process.env.MAX_ADVANCE_DAYS, 90),
  OFFICE_START: process.env.OFFICE_START || '09:00',
  OFFICE_END: process.env.OFFICE_END || '20:00',
  MAX_PEOPLE: 10,
  CONFIRM_WINDOW: num(process.env.CONFIRM_WINDOW_MINUTES, 15),
  SUGGEST_DAYS: num(process.env.SUGGEST_DAYS, 7),
  MAX_SERIES: num(process.env.MAX_SERIES, 12),
  // Shared secret the Cliq bot / MCP server sends as X-Bot-Key (set in Catalyst console, never commit).
  BOT_API_KEY: process.env.BOT_API_KEY || '',
  ALLOWED_DOMAINS: list(process.env.ALLOWED_DOMAINS, 'example.com'),
  WORK_DAYS: list(process.env.WORK_DAYS, '1,2,3,4,5').map(Number),
  // Which Saturdays of the month are working days, e.g. "1,3,5". Default:
  // none (unset, empty or "none").
  WORKING_SATURDAYS: String(process.env.WORKING_SATURDAYS || '').split(',').map(Number).filter((n) => n >= 1 && n <= 5),
  ADMIN_ROLE: 'App Administrator',
  // Requests per person per minute (all / bookings and other changes). 0 turns a limit off.
  RATE_LIMIT_PER_MIN: num(process.env.RATE_LIMIT_PER_MIN, 240),
  WRITE_LIMIT_PER_MIN: num(process.env.WRITE_LIMIT_PER_MIN, 30),
  DEFAULT_ROOMS: [
    { name: 'Meeting Room', max_people: 10 },
    { name: 'Sales Cabin', max_people: 10 },
  ],
};
