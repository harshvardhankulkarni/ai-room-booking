const cfg = require('./config');
const { badRequest } = require('./errors');
const { toMinutes, isValidDate, nowIST, daysBetween } = require('./time');

const EMAIL_RE = /^[^\s@'"\\]+@[^\s@'"\\]+\.[^\s@'"\\]+$/;

function isAllowedEmail(email, domains = cfg.ALLOWED_DOMAINS) {
  const e = String(email || '').toLowerCase();
  return EMAIL_RE.test(e) && domains.includes(e.split('@')[1]);
}

// Returns { startMin, endMin } or throws 400.
function validateBookingTime({ date, start, duration_minutes: duration }, now = nowIST()) {
  if (!isValidDate(date)) throw badRequest('Invalid date');
  const startMin = toMinutes(start);
  if (Number.isNaN(startMin) || startMin % cfg.SLOT_MINUTES !== 0) {
    throw badRequest(`Start time must be on a ${cfg.SLOT_MINUTES}-minute boundary`);
  }
  const dur = Number(duration);
  if (!Number.isInteger(dur) || dur % cfg.SLOT_MINUTES !== 0 || dur < cfg.MIN_DURATION || dur > cfg.MAX_DURATION) {
    throw badRequest(`Duration must be ${cfg.MIN_DURATION}–${cfg.MAX_DURATION} minutes in ${cfg.SLOT_MINUTES}-minute steps`);
  }
  const endMin = startMin + dur;
  if (startMin < toMinutes(cfg.OFFICE_START) || endMin > toMinutes(cfg.OFFICE_END)) {
    throw badRequest(`Bookings must be within office hours ${cfg.OFFICE_START}–${cfg.OFFICE_END}`);
  }
  const currentSlot = Math.floor(now.minutes / cfg.SLOT_MINUTES) * cfg.SLOT_MINUTES;
  if (date < now.date || (date === now.date && startMin < currentSlot)) {
    throw badRequest('Cannot book a time in the past');
  }
  if (daysBetween(now.date, date) > cfg.MAX_ADVANCE_DAYS) {
    throw badRequest(`Cannot book more than ${cfg.MAX_ADVANCE_DAYS} days ahead`);
  }
  return { startMin, endMin };
}

// Co-partner list → unique lowercase emails, organizer excluded. Enforces 1–maxPeople headcount.
function normalizeParticipants(list, organizerEmail, maxPeople = cfg.MAX_PEOPLE) {
  if (list !== undefined && !Array.isArray(list)) throw badRequest('participants must be an array of emails');
  const organizer = organizerEmail.toLowerCase();
  const emails = [...new Set((list || []).map((e) => String(e).trim().toLowerCase()))].filter((e) => e && e !== organizer);
  const bad = emails.filter((e) => !isAllowedEmail(e));
  if (bad.length) throw badRequest(`Not an organization user: ${bad.join(', ')}`);
  const limit = Math.min(cfg.MAX_PEOPLE, maxPeople);
  if (emails.length + 1 > limit) throw badRequest(`A booking can have at most ${limit} people (including you)`);
  return emails;
}

function validateTitle(title) {
  const t = String(title || '').trim();
  if (!t) throw badRequest('Title is required');
  if (t.length > 120) throw badRequest('Title is too long (max 120 characters)');
  return t;
}

const MEETING_TYPES = ['INTERNAL', 'CLIENT'];

// Every booking states why the room is used: internal meeting, or a meeting with a named client.
function validateMeetingInfo({ meeting_type: type, client_name: client, purpose }) {
  const meetingType = String(type || '').toUpperCase();
  if (!MEETING_TYPES.includes(meetingType)) throw badRequest('Choose whether this is an internal or a client meeting');
  const clientName = meetingType === 'CLIENT' ? String(client || '').trim() : '';
  if (meetingType === 'CLIENT' && !clientName) throw badRequest('Client name is required for client meetings');
  if (clientName.length > 150) throw badRequest('Client name is too long (max 150 characters)');
  const p = String(purpose || '').trim();
  if (!p) throw badRequest('Purpose of the meeting is required');
  if (p.length > 500) throw badRequest('Purpose is too long (max 500 characters)');
  return { meeting_type: meetingType, client_name: clientName, purpose: p };
}

const ONLINE_MODES = ['NONE', 'EXISTING', 'ZOHO'];
const URL_RE = /^https:\/\/[^\s"'<>]+$/i;
const ANY_EMAIL_RE = /^[^\s@'"\\<>]+@[^\s@'"\\<>]+\.[^\s@'"\\<>]+$/;

/**
 * Online part of a meeting: none, an existing link the organizer already has, or a new Zoho Meeting.
 * For a new Zoho Meeting: co-hosts must be people in the meeting; guests are external emails (e.g. clients).
 * participants: the booking's co-partner emails (organizer excluded).
 */
function validateOnline(body, organizerEmail, participants) {
  const legacy = body.is_hybrid === true || body.is_hybrid === 'true';
  const mode = String(body.online_mode || (legacy ? 'ZOHO' : 'NONE')).toUpperCase();
  if (!ONLINE_MODES.includes(mode)) throw badRequest('Online meeting must be NONE, EXISTING or ZOHO');
  if (mode === 'NONE') return { online_mode: 'NONE', meeting_link: '', meeting_cohosts: '[]', meeting_guests: '[]', is_hybrid: false };
  if (mode === 'EXISTING') {
    const link = String(body.meeting_link || '').trim();
    if (!URL_RE.test(link) || link.length > 255) throw badRequest('Paste the full meeting link, starting with https://');
    return { online_mode: 'EXISTING', meeting_link: link, meeting_cohosts: '[]', meeting_guests: '[]', is_hybrid: false };
  }
  const inMeeting = new Set(participants.map((e) => e.toLowerCase()));
  const cohosts = [...new Set((Array.isArray(body.cohosts) ? body.cohosts : []).map((e) => String(e).trim().toLowerCase()))].filter((e) => e && e !== organizerEmail);
  const notIn = cohosts.filter((e) => !inMeeting.has(e));
  if (notIn.length) throw badRequest(`Co-hosts must be people in this meeting: ${notIn.join(', ')}`);
  const guests = [...new Set((Array.isArray(body.guests) ? body.guests : []).map((e) => String(e).trim().toLowerCase()))].filter(Boolean)
    .filter((e) => e !== organizerEmail && !inMeeting.has(e));
  const badGuests = guests.filter((e) => !ANY_EMAIL_RE.test(e));
  if (badGuests.length) throw badRequest(`Not a valid email: ${badGuests.join(', ')}`);
  if (guests.length > 20) throw badRequest('At most 20 external guests');
  return {
    online_mode: 'ZOHO', meeting_link: '', meeting_cohosts: JSON.stringify(cohosts), meeting_guests: JSON.stringify(guests), is_hybrid: true,
  };
}

module.exports = {
  validateOnline,
  isAllowedEmail, validateBookingTime, normalizeParticipants, validateTitle, validateMeetingInfo, MEETING_TYPES,
};
