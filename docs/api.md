# API reference

Base path: `/server/booking_api`. Every request needs a signed-in browser session, a bot key with an acting user, or that person's own OAuth token.

| Method | Path | What it does |
|---|---|---|
| GET | /me | current user (also registers them in OrgUsers) |
| GET | /rooms | active rooms |
| GET | /availability?date=YYYY-MM-DD | rooms + confirmed bookings of the day (+ `closed` reason on weekends/holidays) |
| GET | /availability/range?from&days=7 | week overview |
| GET | /holidays | upcoming holidays |
| GET | /crm/accounts?q= | Zoho CRM account search (client picker) |
| GET | /availability/check?date&duration_minutes&start?&room_id?&participants? | is it free? If not, the next best slots (web, Cliq bot, MCP) |
| GET | /users?q= | org directory search (participant picker) |
| GET | /bookings/me | my bookings (organizer or co-partner), last 30 days onward |
| POST | /bookings | `{room_id, date, start:"HH:mm", duration_minutes, title, meeting_type:"INTERNAL" or "CLIENT", client_name, purpose, participants:[emails]}` returns 201, 400 or 409 (409 includes `suggestions`) |
| POST | /bookings/series | same body + `repeat:{frequency:"WEEKLY" or "DAILY", count}` returns created + skipped (with reasons/suggestions) |
| PATCH | /bookings/:id | reschedule `{date?, start?, duration_minutes?, room_id?}` (409 includes `suggestions`) |
| DELETE | /bookings/:id | cancel and free the slot (organizer/admin). If the meeting already started, this works like *end now*. `?scope=series` cancels all upcoming dates of a repeating meeting |
| POST | /bookings/:id/respond | `{response:"ACCEPTED" or "DECLINED"}` an invited person answers (before the start) |
| POST | /bookings/:id/leave | a participant leaves early; their time stops now |
| POST | /bookings/:id/transfer | `{new_host, leave?}` hand the host role to someone in the meeting (and leave) |
| POST | /bookings/:id/confirm | "Yes, we're using the room" (any participant, from 15 min before start) |
| POST | /bookings/:id/extend | meeting running over: take the next 15 min if free (organizer/admin) |
| POST | /bookings/:id/end | end now: keep the time used and free the remaining slots |
| PATCH | /bookings/:id/participants | `{participants:[emails]}` replaces the co-partners |
| PATCH | /bookings/:id/details | change title, type, client or purpose (host or admin) |
| POST | /bookings/:id/reinvite | invite someone again after they declined |
| GET | /users/photo?email= | a colleague's profile photo |
| GET/POST | /cliq/... | chat form, form submit, rooms widget and its buttons |
| GET/POST/DELETE | /me/zoho | connect or disconnect your own Zoho account |
| GET | /reports/time-spent?from&to&department | users see their own data; admins see everyone plus room utilization |
| GET | /reports/time-spent.csv | CSV export |
| GET/POST/PUT | /admin/rooms | add / edit rooms (admin); `GET /admin/rooms/:id/upcoming` returns how many upcoming meetings would be affected |
| POST | /admin/rooms/:id/active | `{active:true or false}`: deactivating cancels upcoming meetings (organizers get alternatives) |
| DELETE | /admin/rooms/:id | cancels upcoming meetings, then archives the room (if it has history, kept in reports) or removes it (never used) |
| GET/POST/DELETE | /admin/holidays | holidays (admin) |
| POST | /admin/holidays/import | `{holidays:[{date, name}]}` bulk import from the CSV upload; returns added + skipped with reasons |
| GET/PUT | /admin/limits | fair-use limits (admin) |
| GET | /admin/audit?from&to&booking_id | activity log (admin) |
