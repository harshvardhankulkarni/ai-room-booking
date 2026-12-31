# Architecture

This document explains how the system is put together, why, and what each choice costs.

## Principles

1. **One API, many channels.** The web app, chat forms, MCP server and AI agent call the same endpoints. No channel has its own rules.
2. **The database settles races.** Correctness under load does not depend on application timing.
3. **A booking never waits for an integration.** Chat, email, calendar, online meetings and CRM are delivered afterwards, with retries.
4. **Identity is proven, never claimed.** This matters most for the AI agent. See [ai-agent.md](ai-agent.md).

## Components

| Component | Trigger | Responsibility |
|---|---|---|
| `app` | Browser | React front end. Each page is its own bundle. |
| `booking_api` | HTTP | Identity, validation, slot lock, suggestions, reports, admin, audit log |
| `mcp_booking` | HTTP | MCP server: turns tool calls into `booking_api` calls |
| `notifier` | Every minute, and straight after a booking | Delivers the outbox, sends reminders, releases unconfirmed rooms, runs the nightly backup |
| `sync_users` | Nightly | Copies the staff directory. When someone leaves, cancels their upcoming meetings and tells the people affected |
| `scheduled_reports` | Daily | Weekly report to admins, monthly report with CSV to management |
| `user_validation` | Sign-up | Accepts only company email domains |

## How double-booking is prevented

Time is divided into 15-minute slots. A booking writes one row per slot, with a key that must be unique:

```
{roomId}_{YYYYMMDD}_{HHmm}        room lock
p{emailHash}_{YYYYMMDD}_{HHmm}    person lock, one per attendee
```

```mermaid
sequenceDiagram
  participant A as Person A
  participant B as Person B
  participant API as booking_api
  participant DB as Database
  A->>API: Book Meeting Room, 10:00
  B->>API: Book Meeting Room, 10:00
  API->>DB: A: insert booking (PENDING) and slot rows
  API->>DB: B: insert booking (PENDING) and slot rows
  DB-->>API: A: accepted
  DB-->>API: B: duplicate key
  API->>DB: B: roll back
  API-->>A: 201 Booked
  API-->>B: 409 Already allocated, plus alternatives
```

- A booking is `PENDING` until all its locks are held. If any step fails, its rows are removed.
- Rescheduling locks the new time **before** it releases the old one, so a clash never loses the original booking.
- If the function dies halfway, the notifier cleans up stale `PENDING` bookings.

The code is in `lockSlots`, `lockPeople` and `createBooking` in [bookingService.js](../functions/booking_api/services/bookingService.js).

## How the next best slot is chosen

[suggestService.js](../functions/booking_api/services/suggestService.js) lists every slot where the room is free, everyone is free and the group fits. Lower scores are better:

```
score = minutes away from the requested time
      + 60 if it is a different room
      + 1440 for each day later
```

The picks are spread across rooms and days, so people don't get three near-identical options. Every `409` from the API includes these suggestions. The web app, chat and agent all show the same ones.

## Notifications: the outbox

`booking_api` writes a row to `NotificationOutbox` and returns. The notifier then works through the steps for that event. Each finished step is recorded on the row, so a retry continues where it stopped. After five failed attempts the row is marked `FAILED` and an administrator is alerted.

## Data

| Table | Holds |
|---|---|
| `Rooms` | Name, office, capacity, active flag |
| `OrgUsers` | Staff directory copy; decides who may use the system |
| `Bookings` | Room, organiser, times, type (internal or client), purpose, status |
| `BookingParticipants` | Each person's answer and their own minutes, which reports are built from |
| `BookingSlots` | The locks: `slot_key` is unique |
| `NotificationOutbox` | Work waiting for the notifier |
| `Holidays`, `Settings` | Closed days, fair-use limits and other settings |
| `UserZohoTokens` | Refresh tokens for people who connected their own account, encrypted with AES-256-GCM |
| `AuditLog` | Who did what, when, and through which channel |

### One interface, three backends

The first version used Catalyst's relational Data Store. It outgrew the free read allowance, so I moved the data to NoSQL and later to PostgreSQL. The booking code did not change: [nosqlStore.js](../functions/booking_api/lib/nosqlStore.js) and [pgStore.js](../functions/booking_api/lib/pgStore.js) offer the same calls as the original store.

In PostgreSQL every record is a JSON document in one table, and partial unique indexes enforce the rules that matter.

## Security

- Catalyst handles sign-in for the browser. Bots and agents use a shared key plus an acting user, or that person's own OAuth token.
- Bot and agent callers are never administrators, so a leaked key can't reach admin functions.
- The bot key is compared in constant time. An empty key means bot access is off.
- Each person has request limits: 240 requests and 30 changes per minute.
- API responses are not cached, except profile photos, which the person's own browser may keep.
- Secrets are never in the project files. [deploy.js](../scripts/deploy.js) adds them for the deployment and then restores the files.

## Interface

The "day ribbon" is one strip per room with a marker for the current time. It appears on the home page and in the week view. Colour always means the same thing: teal is yours, graphite is someone else's, white is free. Layouts are designed never to scroll sideways, and to use controls of at least 44 pixels.

## Trade-offs I accepted

| Choice | Cost |
|---|---|
| JSON documents in PostgreSQL | Easy migration, but number filters run in memory. Fine for an office; not for thousands of rooms. |
| Shared files copied into each function | Each function deploys on its own. Tests check that the copies stay identical. |
| Rate limits counted per instance | They stop runaway scripts, but are not an exact quota. |
| 15-minute slots | Simple, fast locks, but no 10-minute meetings. |
