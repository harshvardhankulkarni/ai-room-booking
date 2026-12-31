const { zohoFetch } = require('../zoho');

// CRM scopes may live in their own Catalyst connection (CRM_CONNECTION); unset = the default connection.
const zoho = (app, url, options = {}) => zohoFetch(app, url, { ...options, connection: process.env.CRM_CONNECTION });

// Client meetings are logged as Zoho CRM Meetings (Events) on the client's Account.
const enabled = () => process.env.CRM_ENABLED === 'true';
const api = () => process.env.CRM_API || 'https://www.zohoapis.in/crm/v6';
const iso = (stamp) => `${String(stamp).slice(0, 10)}T${String(stamp).slice(11, 19)}+05:30`;

function record(booking, roomName, emails) {
  return {
    Event_Title: `${booking.title} (${roomName})`,
    Start_DateTime: iso(booking.start_time),
    End_DateTime: iso(booking.end_time),
    Venue: roomName,
    Description: `${booking.purpose || ''}\nBooked by ${booking.organizer_name} via Room Booking`,
    What_Id: { id: booking.crm_account_id },
    $se_module: 'Accounts',
    Participants: emails.map((email) => ({ type: 'email', participant: email })),
  };
}

const applies = (booking) => enabled() && booking.meeting_type === 'CLIENT' && Boolean(booking.crm_account_id);

async function createEvent(app, booking, roomName, emails) {
  const res = await zoho(app, `${api()}/Events`, { method: 'POST', body: JSON.stringify({ data: [record(booking, roomName, emails)] }) });
  const row = (res.data || [])[0] || {};
  if (row.status && row.status !== 'success') throw new Error(`CRM create failed: ${row.message || row.code}`);
  return String((row.details && row.details.id) || '');
}

async function updateEvent(app, booking, roomName, emails) {
  await zoho(app, `${api()}/Events/${encodeURIComponent(booking.crm_event_id)}`, {
    method: 'PUT', body: JSON.stringify({ data: [record(booking, roomName, emails)] }),
  });
}

async function deleteEvent(app, booking) {
  await zoho(app, `${api()}/Events/${encodeURIComponent(booking.crm_event_id)}`, { method: 'DELETE' });
}

module.exports = {
  enabled, applies, createEvent, updateEvent, deleteEvent,
};
