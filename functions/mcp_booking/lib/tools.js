/**
 * The 13 MCP tools (docs/ai-agent.md). Each one is a direct call to a
 * booking_api endpoint through `api`, which is already bound to the authenticated caller.
 *
 * Deliberately absent from every input schema: any "acting user" / "booked by" / "on behalf of"
 * field. Who is booking comes only from the request headers (lib/auth.js). `participants` are
 * invitees, not the identity of the caller. No admin endpoints are exposed.
 */
const { z } = require('zod');
const { fromApi, fail } = require('./results');

const id = (what) => z.string().trim().regex(/^[A-Za-z0-9_-]{1,40}$/, `Invalid ${what}`);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('Date as YYYY-MM-DD (office time zone, IST)');
const start = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).describe('Start time as HH:MM, 24-hour, on a 15-minute boundary');
const duration = z.number().int().min(15).max(480).multipleOf(15)
  .describe('Length in minutes, in 15-minute steps (the office limit, normally 15–120, is enforced by the server)');
const email = z.string().trim().toLowerCase().email();
const participants = z.array(email).max(9)
  .describe('Emails of colleagues to invite (not including the user, who is always the organizer). Use find_people to look them up.');
const roomId = id('room_id').describe('Room id from list_rooms');
const bookingId = id('booking_id').describe('Booking id from list_my_bookings');

const bookingFields = {
  room_id: roomId,
  date,
  start,
  duration_minutes: duration,
  title: z.string().trim().min(1).max(120).describe('Short meeting title'),
  meeting_type: z.enum(['INTERNAL', 'CLIENT']).describe('INTERNAL, or CLIENT for a meeting with a customer'),
  client_name: z.string().trim().max(150).optional().describe('Required when meeting_type is CLIENT. Use find_client to match the CRM name.'),
  crm_account_id: z.string().trim().regex(/^\d{1,30}$/).optional().describe('CRM account id from find_client, if one matched'),
  purpose: z.string().trim().min(1).max(500).describe('Why the room is needed (required)'),
  participants: participants.default([]),
};

const CONFIRM_RULE = 'IMPORTANT: Only call this tool AFTER you have shown the user the exact details '
  + '(room, date, start–end, title, meeting type/client, purpose, people) and the user has explicitly '
  + 'answered YES in their latest message. If they have not confirmed, or said no, or changed anything, '
  + 'ask again instead of calling this tool. Never call it on your own initiative.';

const READ = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

const path = (bookingIdValue, suffix = '') => `/bookings/${encodeURIComponent(bookingIdValue)}${suffix}`;

function availabilityQuery(a) {
  return {
    date: a.date,
    duration_minutes: a.duration_minutes,
    start: a.start,
    room_id: a.room_id,
    participants: (a.participants || []).join(','),
    limit: a.limit,
    days: a.days,
  };
}

function registerTools(server, api) {
  server.registerTool('list_rooms', {
    title: 'List rooms',
    description: 'List the bookable meeting rooms with their id, name and capacity.',
    annotations: READ,
  }, async () => fromApi(await api.get('/rooms')));

  server.registerTool('find_people', {
    title: 'Find colleagues',
    description: 'Search the company directory by name or email, to get the emails of people to invite.',
    inputSchema: { query: z.string().trim().min(1).max(100).describe('Part of a name or email') },
    annotations: READ,
  }, async ({ query }) => fromApi(await api.get('/users', { q: query })));

  server.registerTool('check_availability', {
    title: 'Check a slot',
    description: 'Check whether a specific time is free (room, the user and any participants). '
      + 'If it is not, the answer includes the best alternative slots in `suggestions`. Does not book anything.',
    inputSchema: {
      date,
      duration_minutes: duration,
      start: start.optional(),
      room_id: roomId.optional().describe('Leave out for "any room"'),
      participants: participants.optional(),
    },
    annotations: READ,
  }, async (a) => fromApi(await api.get('/availability/check', availabilityQuery(a))));

  server.registerTool('suggest_slots', {
    title: 'Suggest free slots',
    description: 'Find the earliest / best free slots for a meeting. Leave out `start` for "any time that day"; '
      + 'searches following working days if the day is full. Does not book anything.',
    inputSchema: {
      date,
      duration_minutes: duration,
      start: start.optional().describe('Preferred start (HH:MM); leave out for the earliest options'),
      room_id: roomId.optional().describe('Leave out for "any room"'),
      participants: participants.optional(),
      limit: z.number().int().min(1).max(10).optional().describe('How many options (default 3, max 10)'),
      days: z.number().int().min(1).max(90).optional().describe('How many working days ahead to search (default 7)'),
    },
    annotations: READ,
  }, async (a) => fromApi(await api.get('/availability/check', availabilityQuery(a))));

  server.registerTool('book_room', {
    title: 'Book a room',
    description: `Book a meeting room for the current user (always the organizer). ${CONFIRM_RULE} `
      + 'If the slot is taken the result has conflict=true and `suggestions`: offer those to the user, '
      + 'then (after a new yes) book the chosen one.',
    inputSchema: bookingFields,
    annotations: WRITE,
  }, async (a) => fromApi(await api.post('/bookings', a)));

  server.registerTool('list_my_bookings', {
    title: 'My bookings',
    description: "List the current user's own bookings and meetings they are invited to (ids, rooms, times, status).",
    annotations: READ,
  }, async () => fromApi(await api.get('/bookings/me')));

  server.registerTool('cancel_booking', {
    title: 'Cancel a booking',
    description: 'Cancel one of the user\'s bookings and free the room. Confirm with the user which meeting '
      + '(title, date, time) before calling. Set whole_series to cancel all future dates of a repeating meeting.',
    inputSchema: {
      booking_id: bookingId,
      whole_series: z.boolean().optional().describe('true = cancel every future meeting in this repeating series'),
    },
    annotations: { ...WRITE, destructiveHint: true },
  }, async ({ booking_id: b, whole_series: series }) => fromApi(await api.del(path(b), series ? { scope: 'series' } : undefined)));

  server.registerTool('confirm_room_in_use', {
    title: "Confirm I'm using the room",
    description: 'Confirm the user is actually using the room for a booking that is about to start or has started '
      + '(answers the "are you using it?" reminder so the room is not released).',
    inputSchema: { booking_id: bookingId },
    annotations: WRITE,
  }, async ({ booking_id: b }) => fromApi(await api.post(path(b, '/confirm'))));

  server.registerTool('extend_meeting', {
    title: 'Extend a meeting',
    description: 'Extend a meeting that is in progress by the standard step, if the room and people are free.',
    inputSchema: { booking_id: bookingId },
    annotations: WRITE,
  }, async ({ booking_id: b }) => fromApi(await api.post(path(b, '/extend'))));

  server.registerTool('end_meeting', {
    title: 'End a meeting now',
    description: 'End a meeting that is in progress now and free the room for others.',
    inputSchema: { booking_id: bookingId },
    annotations: { ...WRITE, destructiveHint: true },
  }, async ({ booking_id: b }) => fromApi(await api.post(path(b, '/end'))));

  server.registerTool('reschedule_booking', {
    title: 'Reschedule a booking',
    description: 'Move one of the user\'s bookings to a new date, time, length and/or room. Only the given fields '
      + 'change. Confirm the new details with the user (explicit yes) before calling. If the new slot is taken '
      + 'the result has conflict=true and `suggestions` to offer.',
    inputSchema: {
      booking_id: bookingId,
      date: date.optional(),
      start: start.optional(),
      duration_minutes: duration.optional(),
      room_id: roomId.optional(),
    },
    annotations: WRITE,
  }, async ({ booking_id: b, ...changes }) => {
    const body = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined));
    if (!Object.keys(body).length) return fail(400, { error: 'Give at least one of date, start, duration_minutes or room_id' });
    return fromApi(await api.patch(path(b), body));
  });

  server.registerTool('book_repeating', {
    title: 'Book a repeating meeting',
    description: `Book the same room and time on several dates (DAILY = working days, WEEKLY = same weekday). ${CONFIRM_RULE} `
      + 'Free dates are booked; busy or closed dates come back in `skipped`, each with `suggestions` to offer.',
    inputSchema: {
      ...bookingFields,
      date: date.describe('First date, YYYY-MM-DD'),
      frequency: z.enum(['DAILY', 'WEEKLY']),
      count: z.number().int().min(2).max(52).describe('Number of meetings in total (the server limit, normally 12, applies)'),
    },
    annotations: WRITE,
  }, async ({ frequency, count, ...fields }) => fromApi(await api.post('/bookings/series', { ...fields, repeat: { frequency, count } })));

  server.registerTool('find_client', {
    title: 'Find a client',
    description: 'Search CRM accounts by name, to fill client_name (and crm_account_id) for a CLIENT meeting.',
    inputSchema: { query: z.string().trim().min(1).max(100).describe('Part of the company name') },
    annotations: READ,
  }, async ({ query }) => fromApi(await api.get('/crm/accounts', { q: query })));
}

const TOOL_NAMES = [
  'list_rooms', 'find_people', 'check_availability', 'suggest_slots', 'book_room', 'list_my_bookings',
  'cancel_booking', 'confirm_room_in_use', 'extend_meeting', 'end_meeting', 'reschedule_booking',
  'book_repeating', 'find_client',
];

module.exports = { registerTools, TOOL_NAMES, CONFIRM_RULE };
