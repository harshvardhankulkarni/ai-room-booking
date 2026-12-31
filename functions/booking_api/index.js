const express = require('express');
const { attachUser, requireAdmin } = require('./lib/auth');
const { HttpError } = require('./lib/errors');
const cfg = require('./lib/config');
const { rateLimit } = require('./lib/rateLimit');
const policy = require('./lib/policy');
const { audit, listAudit } = require('./lib/audit');
const { integrationStatus } = require('./lib/outbox');
const zohoAccounts = require('./services/zohoAccountService');
const cliqSvc = require('./services/cliqService');
const zohoUserAuth = require('./lib/zohoUserAuth');
const userPhoto = require('./lib/userPhoto');

// Public address of this app, used for the Zoho OAuth redirect (PUBLIC_ORIGIN overrides).
const originOf = (req) => process.env.PUBLIC_ORIGIN || `https://${req.get('x-forwarded-host') || req.get('host')}`;
const bookings = require('./services/bookingService');
const rooms = require('./services/roomService');
const users = require('./services/userService');
const reports = require('./services/reportService');
const suggest = require('./services/suggestService');
const crm = require('./services/crmService');
const setup = require('./services/setupService');

const app = express();
app.disable('x-powered-by'); // don't advertise the framework
// Every response holds personal data: never cached; no referrer; no camera / mic / location.
app.use((req, res, next) => {
  res.set({
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  });
  next();
});
app.use(express.json({ limit: '100kb' }));
app.use(attachUser);
// Per person, after sign-in: a runaway script or loop can't flood the database.
if (cfg.RATE_LIMIT_PER_MIN > 0) app.use(rateLimit({ limit: cfg.RATE_LIMIT_PER_MIN }));
if (cfg.WRITE_LIMIT_PER_MIN > 0) app.use(rateLimit({ limit: cfg.WRITE_LIMIT_PER_MIN, writesOnly: true }));

// Wrap async handlers so thrown errors reach the error middleware.
const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

// Conflict: hand back the best alternatives so the client (web or bot) can offer them.
async function withSuggestions(req, fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof HttpError && err.status === 409 && !err.details) {
      err.details = { suggestions: await suggest.suggestFor(req.catalyst, req.user, req.body || {}) };
    }
    throw err;
  }
}

// Setup check after deploying: which Data Store tables exist (read-only, any signed-in user).
app.get('/setup-check', h(async (req, res) => res.json({ user: req.user.email, isAdmin: req.user.isAdmin, ...(await setup.checkSetup(req.catalyst)) })));

app.get('/me', h(async (req, res) => {
  await users.ensureOrgUser(req.catalyst, req.user);
  res.json(req.user);
}));

app.get('/rooms', h(async (req, res) => res.json(await rooms.listRooms(req.catalyst))));
// "Is this free? If not, what's the next best option?" (web form, Cliq bot, MCP)
app.get('/availability/check', h(async (req, res) => res.json(await suggest.check(req.catalyst, req.user, req.query))));
app.get('/availability/range', h(async (req, res) => res.json(await bookings.availabilityRange(req.catalyst, req.query.from, req.query.days))));
app.get('/availability', h(async (req, res) => res.json(await bookings.availability(req.catalyst, req.query.date))));
app.get('/users', h(async (req, res) => res.json(await users.searchUsers(req.catalyst, req.query.q))));
// A colleague's Zoho profile photo for the avatars. The one response the browser may keep (privately, a
// day); no photo / not a colleague / Zoho unreachable → 404 and the app shows initials.
app.get('/users/photo', h(async (req, res) => {
  const photo = await userPhoto.photoFor(req.catalyst, req.query.email);
  if (!photo) {
    res.set('Cache-Control', `private, max-age=${userPhoto.NEGATIVE_MAX_AGE_S}`);
    return res.status(404).json({ error: 'No photo' });
  }
  res.set({ 'Content-Type': photo.type, 'Cache-Control': 'private, max-age=86400' });
  return res.send(photo.body);
}));
app.get('/holidays', h(async (req, res) => res.json(await policy.listHolidays(req.catalyst))));
app.get('/crm/accounts', h(async (req, res) => res.json(await crm.searchAccounts(req.catalyst, req.query.q))));

app.get('/bookings/me', h(async (req, res) => res.json(await bookings.myBookings(req.catalyst, req.user))));
app.post('/bookings', h(async (req, res) => {
  await users.ensureOrgUser(req.catalyst, req.user);
  res.status(201).json(await withSuggestions(req, () => bookings.createBooking(req.catalyst, req.user, req.body || {})));
}));
app.post('/bookings/series', h(async (req, res) => {
  await users.ensureOrgUser(req.catalyst, req.user);
  const result = await bookings.createSeries(req.catalyst, req.user, req.body || {});
  if (!result.created.length) return res.status(409).json({ error: 'None of the dates could be booked', ...result });
  return res.status(201).json(result);
}));
app.patch('/bookings/:id', h(async (req, res) => {
  res.json(await withSuggestions(req, () => bookings.reschedule(req.catalyst, req.user, req.params.id, req.body || {})));
}));
app.delete('/bookings/:id', h(async (req, res) => {
  res.json(req.query.scope === 'series'
    ? await bookings.cancelSeries(req.catalyst, req.user, req.params.id)
    : await bookings.cancelBooking(req.catalyst, req.user, req.params.id));
}));
// Each invited person answers for themselves; anyone can leave early; the host can hand over.
app.post('/bookings/:id/respond', h(async (req, res) => res.json(await bookings.respond(req.catalyst, req.user, req.params.id, req.body || {}))));
app.post('/bookings/:id/leave', h(async (req, res) => res.json(await bookings.leaveMeeting(req.catalyst, req.user, req.params.id))));
app.post('/bookings/:id/transfer', h(async (req, res) => res.json(await bookings.transferHost(req.catalyst, req.user, req.params.id, req.body || {}))));
app.post('/bookings/:id/confirm', h(async (req, res) => res.json(await bookings.confirmUsage(req.catalyst, req.user, req.params.id))));
app.post('/bookings/:id/extend', h(async (req, res) => res.json(await bookings.extendMeeting(req.catalyst, req.user, req.params.id))));
app.post('/bookings/:id/end', h(async (req, res) => res.json(await bookings.endMeeting(req.catalyst, req.user, req.params.id))));
app.patch('/bookings/:id/details', h(async (req, res) => res.json(await bookings.updateDetails(req.catalyst, req.user, req.params.id, req.body || {}))));
app.post('/bookings/:id/reinvite', h(async (req, res) => res.json(await bookings.reinvite(req.catalyst, req.user, req.params.id, req.body || {}))));
app.patch('/bookings/:id/participants', h(async (req, res) => {
  res.json(await bookings.updateParticipants(req.catalyst, req.user, req.params.id, req.body || {}));
}));

app.get('/reports/time-spent', h(async (req, res) => res.json(await reports.timeSpent(req.catalyst, req.user, req.query))));
app.get('/reports/time-spent.csv', h(async (req, res) => {
  const report = await reports.timeSpent(req.catalyst, req.user, req.query);
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="room-time-${report.from}_to_${report.to}.csv"`);
  res.send(`﻿${reports.toCsv(report)}`);
}));

// ---- Admin ----
app.get('/admin/rooms', requireAdmin, h(async (req, res) => res.json(await rooms.listRooms(req.catalyst, { includeInactive: true }))));
app.post('/admin/rooms', requireAdmin, h(async (req, res) => {
  const room = await rooms.createRoom(req.catalyst, req.body || {});
  await audit(req.catalyst, req.user, 'ROOM_ADDED', '', { room: room.name });
  res.status(201).json(room);
}));
app.get('/admin/rooms/:id/upcoming', requireAdmin, h(async (req, res) => {
  res.json({ count: (await bookings.upcomingInRoom(req.catalyst, req.params.id)).length });
}));
app.put('/admin/rooms/:id', requireAdmin, h(async (req, res) => {
  const before = await rooms.getRoom(req.catalyst, req.params.id);
  const room = await rooms.updateRoom(req.catalyst, req.params.id, req.body || {});
  // Disabling a room cancels its upcoming meetings; organizers get alternatives.
  const cancelled = before.is_active && !room.is_active ? await bookings.cancelForDisabledRoom(req.catalyst, req.user, room.id) : 0;
  await audit(req.catalyst, req.user, 'ROOM_UPDATED', '', { room: room.name, active: room.is_active, cancelled });
  res.json({ ...room, cancelled });
}));
// Activate / deactivate. Deactivating cancels upcoming meetings (organizers get alternatives).
app.post('/admin/rooms/:id/active', requireAdmin, h(async (req, res) => {
  const active = Boolean(req.body && req.body.active);
  const before = await rooms.getRoom(req.catalyst, req.params.id);
  const room = await rooms.setActive(req.catalyst, req.params.id, active);
  const cancelled = before.is_active && !active ? await bookings.cancelForDisabledRoom(req.catalyst, req.user, room.id) : 0;
  await audit(req.catalyst, req.user, active ? 'ROOM_ACTIVATED' : 'ROOM_DEACTIVATED', '', { room: room.name, cancelled });
  res.json({ ...room, cancelled });
}));
// Delete: cancel upcoming meetings first, then archive (has history) or remove (never used).
app.delete('/admin/rooms/:id', requireAdmin, h(async (req, res) => {
  const room = await rooms.getRoom(req.catalyst, req.params.id);
  const cancelled = await bookings.cancelForDisabledRoom(req.catalyst, req.user, room.id, 'ROOM_REMOVED');
  const result = await rooms.deleteRoom(req.catalyst, room.id);
  await audit(req.catalyst, req.user, 'ROOM_DELETED', '', { room: room.name, cancelled, kept_for_reports: result.deleted === 'archived' });
  res.json({ ...result, cancelled });
}));
app.get('/admin/holidays', requireAdmin, h(async (req, res) => res.json(await policy.listHolidays(req.catalyst))));
app.post('/admin/holidays', requireAdmin, h(async (req, res) => {
  const list = await policy.addHoliday(req.catalyst, req.body || {});
  await audit(req.catalyst, req.user, 'HOLIDAY_ADDED', '', req.body || {});
  res.status(201).json(list);
}));
app.post('/admin/holidays/import', requireAdmin, h(async (req, res) => {
  const result = await policy.importHolidays(req.catalyst, (req.body || {}).holidays);
  await audit(req.catalyst, req.user, 'HOLIDAYS_IMPORTED', '', { added: result.added.length, skipped: result.skipped.length });
  res.json(result);
}));
app.delete('/admin/holidays/:id', requireAdmin, h(async (req, res) => {
  const list = await policy.removeHoliday(req.catalyst, req.params.id);
  await audit(req.catalyst, req.user, 'HOLIDAY_REMOVED', '', { id: req.params.id });
  res.json(list);
}));
app.get('/admin/limits', requireAdmin, h(async (req, res) => res.json(await policy.getLimits(req.catalyst))));
app.put('/admin/limits', requireAdmin, h(async (req, res) => {
  const limits = await policy.setLimits(req.catalyst, req.body || {});
  await audit(req.catalyst, req.user, 'LIMITS_CHANGED', '', limits);
  res.json(limits);
}));
// Each person's own Zoho account (calendar events and Zoho Meetings created as them).
// Zoho Cliq: /bookroom form + submit, and the "Rooms" widget. Called by the Cliq functions as the
// person using Cliq (bot key + their email), like the RoomBot buttons.
app.get('/cliq/bookroom/form', h(async (req, res) => {
  const mentioned = String(req.query.people || '').split(',').map((x) => x.trim()).filter(Boolean);
  res.json(await cliqSvc.bookingForm(req.catalyst, req.user, cliqSvc.parseQuick(req.query.text), mentioned));
}));
app.post('/cliq/bookroom/submit', h(async (req, res) => {
  await users.ensureOrgUser(req.catalyst, req.user);
  res.json(await cliqSvc.submitForm(req.catalyst, req.user, (req.body && req.body.values) || {}));
}));
app.get('/cliq/widget', h(async (req, res) => res.json(await cliqSvc.widget(req.catalyst, req.user, { tab: req.query.tab }))));
app.post('/cliq/widget/action', h(async (req, res) => res.json(await cliqSvc.widgetAction(req.catalyst, req.user, req.body && req.body.id))));

app.get('/me/zoho', h(async (req, res) => res.json({ ...(await zohoAccounts.status(req.catalyst, req.user)), redirect_uri: zohoUserAuth.redirectUri(originOf(req)) })));
app.post('/me/zoho/connect', h(async (req, res) => res.json(await zohoAccounts.start(req.catalyst, req.user, originOf(req)))));
app.delete('/me/zoho', h(async (req, res) => res.json(await zohoAccounts.disconnect(req.catalyst, req.user))));
app.get('/oauth/zoho/callback', h(async (req, res) => {
  const out = await zohoAccounts.callback(req.catalyst, req.user, req.query || {}, originOf(req));
  const q = out.ok ? 'zoho=connected' : `zoho_error=${encodeURIComponent(out.message)}`;
  res.redirect(302, `${originOf(req)}/app/meetings?${q}`);
}));
app.get('/admin/zoho-oauth', requireAdmin, h(async (req, res) => res.json(await zohoUserAuth.publicConfig(req.catalyst, originOf(req)))));
app.put('/admin/zoho-oauth', requireAdmin, h(async (req, res) => {
  const body = req.body || {};
  if (!String(body.client_id || '').trim()) return res.status(400).json({ error: 'Client ID is required' });
  await zohoUserAuth.saveOAuthClient(req.catalyst, { client_id: body.client_id, client_secret: body.client_secret });
  await audit(req.catalyst, req.user, 'ZOHO_CLIENT_SAVED', '', { client_id: String(body.client_id).trim() });
  return res.json(await zohoUserAuth.publicConfig(req.catalyst, originOf(req)));
}));
app.get('/admin/integrations', requireAdmin, h(async (req, res) => res.json(await integrationStatus(req.catalyst, req.query))));
app.get('/admin/audit', requireAdmin, h(async (req, res) => res.json(await listAudit(req.catalyst, req.query))));

app.use((req, res) => res.status(404).json({ error: 'Not found' }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, ...(err.details || {}) });
  console.error(err);
  if ((err && err.code) === 'FREE_USAGE_LIMIT_REACHED' || /free tier allowance/i.test(String(err && err.message))) {
    return res.status(503).json({
      code: 'USAGE_LIMIT',
      error: 'The room booking app has reached its Catalyst usage limit, so it cannot read or save bookings right now. '
        + 'An administrator needs to add a payment method in the Catalyst console (Billing).',
    });
  }
  if ((err && err.code) === 'STORE_UNAVAILABLE') {
    return res.status(503).json({ code: 'STORE_UNAVAILABLE', error: err.message });
  }
  return res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

module.exports = app;
