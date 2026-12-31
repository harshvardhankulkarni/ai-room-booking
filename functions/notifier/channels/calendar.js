const { zohoFetch } = require('../zoho');

// Every booking is an event in the connected account's calendar (Catalyst connection CALENDAR_CONNECTION,
// e.g. zoho_calender). The organizer and co-partners are attendees, so Zoho Calendar invites them and the
// slot shows in their own calendars. CALENDAR_UID picks a calendar; empty = the account's default calendar.
const enabled = () => process.env.CALENDAR_ENABLED === 'true';
const api = () => process.env.CALENDAR_API || 'https://calendar.zoho.in/api/v1';
// auth = a person's own token (their calendar); without it the shared connection is used.
const zoho = (app, url, options = {}, auth) => zohoFetch(app, url, { ...options, connection: process.env.CALENDAR_CONNECTION || undefined, auth });

const foundUid = new Map(); // account key -> default calendar uid
async function calendarUid(app, auth) {
  if (!auth && process.env.CALENDAR_UID) return process.env.CALENDAR_UID;
  const key = auth ? auth.key : 'shared';
  if (foundUid.has(key)) return foundUid.get(key);
  const res = await zoho(app, `${api()}/calendars`, {}, auth);
  const list = res.calendars || [];
  const pick = list.find((c) => c.isdefault === true || c.isdefault === 'true') || list[0];
  if (!pick || !pick.uid) throw new Error('Zoho Calendar: the connected account has no calendar');
  foundUid.set(key, pick.uid);
  return pick.uid;
}
const events = async (app, auth) => `${api()}/calendars/${encodeURIComponent(await calendarUid(app, auth))}/events`;

// Event ids look like abc123@zoho.in; Zoho expects the @ as-is in the path (%40 gives 404).
const eventPath = (id) => encodeURIComponent(String(id)).replace(/%40/g, '@');

const calTime = (stamp) => `${stamp.slice(0, 10).replace(/-/g, '')}T${stamp.slice(11, 19).replace(/:/g, '')}+0530`;

function eventData(booking, roomName, emails) {
  const type = booking.meeting_type === 'CLIENT' ? `Client meeting with ${booking.client_name}` : 'Internal meeting';
  return {
    title: booking.title,
    location: roomName,
    description: [`${type}.`, booking.purpose ? `Purpose: ${booking.purpose}` : '', booking.meeting_link ? `Online: ${booking.meeting_link}` : '',
      `Booked by ${booking.organizer_name} in Room Booking.`].filter(Boolean).join('\n'),
    dateandtime: { timezone: 'Asia/Kolkata', start: calTime(booking.start_time), end: calTime(booking.end_time) },
    // Zoho rejects an empty list (ARRAY_SIZE_OUT_OF_RANGE): an organizer booking alone gets none.
    // notify_attendee 1: Zoho Calendar emails the invitation (and later changes) to the attendees,
    // from the account that owns the event, i.e. the organizer when they connected their own Zoho.
    ...(emails.length ? { attendees: emails.map((email) => ({ email, permission: 1, attendance: 1 })), notify_attendee: 1 } : {}),
  };
}

// Zoho's reply names the event id uid, id or eventid depending on the endpoint version.
const eventOf = (res) => {
  const ev = (res.events || res.event || [])[0] || res.event || {};
  return { id: String(ev.uid || ev.id || ev.eventid || ''), etag: String(ev.etag || ev.edit_tag || '') };
};

async function createEvent(app, booking, roomName, emails, auth) {
  const data = eventData(booking, roomName, emails);
  const res = await zoho(app, `${await events(app, auth)}?eventdata=${encodeURIComponent(JSON.stringify(data))}`, { method: 'POST' }, auth);
  const ev = eventOf(res);
  // Without the id later changes can't reach the event, so this must not pass silently.
  if (!ev.id) throw new Error(`Zoho Calendar: no event id in reply ${JSON.stringify(res).slice(0, 200)}`);
  return { uid: ev.id, etag: ev.etag };
}

// Zoho only accepts a change that carries the event's current etag, so read it right before changing
// (it also changes when someone edits the event in their calendar). Falls back to the saved one.
async function currentEtag(app, url, saved, auth) {
  try {
    return eventOf(await zoho(app, url, {}, auth)).etag || String(saved || '');
  } catch (e) {
    return String(saved || '');
  }
}

async function updateEvent(app, booking, roomName, emails, auth) {
  const url = `${await events(app, auth)}/${eventPath(booking.calendar_event_id)}`;
  const data = { ...eventData(booking, roomName, emails), etag: await currentEtag(app, url, booking.calendar_etag, auth) };
  const res = await zoho(app, `${url}?eventdata=${encodeURIComponent(JSON.stringify(data))}`, { method: 'PUT' }, auth);
  const ev = eventOf(res);
  return { uid: ev.id || booking.calendar_event_id, etag: ev.etag || data.etag };
}

async function deleteEvent(app, booking, auth) {
  const url = `${await events(app, auth)}/${eventPath(booking.calendar_event_id)}`;
  // Attendees get Zoho Calendar's cancellation email.
  await zoho(app, `${url}?eventdata=${encodeURIComponent(JSON.stringify({ notify_attendee: 1 }))}`, {
    method: 'DELETE', headers: { etag: await currentEtag(app, url, booking.calendar_etag, auth) },
  }, auth);
}

module.exports = {
  enabled, createEvent, updateEvent, deleteEvent, eventData,
};
