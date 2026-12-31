const { zohoFetch } = require('../zoho');

// Zoho Meeting scopes may live in their own Catalyst connection (MEETING_CONNECTION); unset = the default connection.
// auth = the organizer's own token (they host it in their own Meeting account); without it the shared connection.
const zoho = (app, url, options = {}, auth) => zohoFetch(app, url, { ...options, connection: process.env.MEETING_CONNECTION || undefined, auth });

// Hybrid meetings get a Zoho Meeting session; the join link goes into every Cliq message and email.
const enabled = () => process.env.MEETING_ENABLED === 'true';
const api = () => process.env.MEETING_API || 'https://meeting.zoho.in/api/v2';
// The Meeting organization (zsoid) and a default host (zuid) come from the connected account
// unless MEETING_ZSOID / MEETING_PRESENTER are set.
const found = new Map(); // account key -> { zsoid, zuid }
async function account(app, auth) {
  if (!auth && process.env.MEETING_ZSOID) return { zsoid: process.env.MEETING_ZSOID, zuid: process.env.MEETING_PRESENTER || '' };
  const key = auth ? auth.key : 'shared';
  if (found.has(key)) return found.get(key);
  const u = (await zoho(app, `${api()}/user.json`, {}, auth)).userDetails || {};
  if (!u.zsoid) throw new Error('Zoho Meeting: this Zoho account has no Meeting organization');
  const acc = { zsoid: String(u.zsoid), zuid: String(u.zuid || '') };
  found.set(key, acc);
  return acc;
}
const base = async (app, auth) => `${api()}/${(await account(app, auth)).zsoid}`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Zoho Meeting expects e.g. "Oct 08, 2026 03:00 PM" in the given timezone.
function meetingTime(stamp) {
  const s = String(stamp);
  const h = Number(s.slice(11, 13));
  const hour12 = String(((h + 11) % 12) + 1).padStart(2, '0');
  return `${MONTHS[Number(s.slice(5, 7)) - 1]} ${s.slice(8, 10)}, ${s.slice(0, 4)} ${hour12}:${s.slice(14, 16)} ${h < 12 ? 'AM' : 'PM'}`;
}

const list = (v) => { try { const a = JSON.parse(v || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } };

// Everyone in the room booking plus external guests (e.g. the client) is invited.
// Zoho's create-meeting API has no co-host field, so co-hosts are invited and named in the agenda;
// the host promotes them in Zoho Meeting.
// Zoho refuses a start time in the past ("The schedule time must be in the future"). A meeting booked
// after its slot began starts 2 minutes from now (whole minute) and still ends with the booking.
const LEAD_MS = 2 * 60000;
const istMs = (stamp) => Date.parse(`${String(stamp).slice(0, 19).replace(' ', 'T')}Z`) - 330 * 60000;
const istStamp = (ms) => new Date(ms + 330 * 60000).toISOString().slice(0, 19).replace('T', ' ');
function timing(booking, now) {
  const start = istMs(booking.start_time);
  const end = booking.end_time ? istMs(booking.end_time) : start + Number(booking.duration_minutes) * 60000;
  if (start >= now + LEAD_MS) return { startTime: meetingTime(booking.start_time), duration: end - start };
  const at = Math.ceil((now + LEAD_MS) / 60000) * 60000;
  return { startTime: meetingTime(istStamp(at)), duration: Math.max(end - at, 60000) };
}

function session(booking, roomName, emails, presenter, now = Date.now()) {
  const cohosts = list(booking.meeting_cohosts);
  const invitees = [...new Set([...emails, ...list(booking.meeting_guests)])];
  return {
    session: {
      topic: booking.title,
      agenda: `${booking.purpose || ''} (Room: ${roomName})${cohosts.length ? `. Co-hosts: ${cohosts.join(', ')}` : ''}`,
      presenter: presenter || process.env.MEETING_PRESENTER,
      ...timing(booking, now),
      timezone: 'Asia/Kolkata',
      ...(invitees.length ? { participants: invitees.map((email) => ({ email })) } : {}),
    },
  };
}

const applies = (booking) => enabled() && (booking.online_mode === 'ZOHO'
  || (!booking.online_mode && (booking.is_hybrid === true || booking.is_hybrid === 'true')));

/**
 * The organizer hosts their own meeting (presenter = their Zoho user id). If they can't host
 * (e.g. no Zoho Meeting licence), fall back to the service account in MEETING_PRESENTER.
 */
async function create(app, booking, roomName, emails, organizerZuid, auth) {
  if (auth) {
    // The organizer's own account: they are the host.
    const me = await account(app, auth);
    const res = await zoho(app, `${await base(app, auth)}/sessions.json`, {
      method: 'POST', body: JSON.stringify(session(booking, roomName, emails, me.zuid || organizerZuid)),
    }, auth);
    const s = res.session || {};
    return { key: String(s.meetingKey || ''), link: s.joinLink || '' };
  }
  const { zuid } = await account(app);
  const fallback = process.env.MEETING_PRESENTER || zuid;
  const url = `${await base(app)}/sessions.json`;
  const post = (presenter) => zoho(app, url, {
    method: 'POST', body: JSON.stringify(session(booking, roomName, emails, presenter)),
  });
  let res;
  try {
    res = await post(organizerZuid || fallback);
  } catch (err) {
    if (!organizerZuid || !fallback || organizerZuid === fallback) throw err;
    res = await post(fallback);
  }
  const s = res.session || {};
  return { key: String(s.meetingKey || ''), link: s.joinLink || '' };
}

async function update(app, booking, roomName, emails, organizerZuid, auth) {
  const { zuid } = await account(app, auth);
  const presenter = auth ? zuid || organizerZuid : organizerZuid || process.env.MEETING_PRESENTER || zuid;
  await zoho(app, `${await base(app, auth)}/sessions/${encodeURIComponent(booking.meeting_key)}.json`, {
    method: 'PUT', body: JSON.stringify(session(booking, roomName, emails, presenter)),
  }, auth);
}

async function remove(app, booking, auth) {
  await zoho(app, `${await base(app, auth)}/sessions/${encodeURIComponent(booking.meeting_key)}.json`, { method: 'DELETE' }, auth);
}

module.exports = {
  enabled, applies, create, update, remove, meetingTime, session,
};
