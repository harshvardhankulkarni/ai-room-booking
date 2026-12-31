# Room Booking: one booking engine for the web, chat and AI agents

A meeting-room booking system where people can book from a web app, from forms in team chat, or by asking an AI agent in plain language. All of them go through the same API and the same rules, and a room can't be double-booked from any of them.

![Home screen with the current meeting, the next meeting and live room status](docs/images/home.png)

**Contents:** [The problem](#the-problem) · [The solution](#the-solution) · [Architecture](#architecture) · [AI layer](#ai-layer-mcp-server-and-agent) · [Engineering decisions](#engineering-decisions) · [Run it](#run-it) · [Status](#status)

> The company, people, clients and addresses in this repository are made up. It is a cleaned copy of a system I designed and built.

## The problem

Shared meeting rooms look like a calendar problem. The hard part is what happens around the booking:

| What goes wrong | What the system has to do |
|---|---|
| Two people book the same room at the same moment | Guarantee a single winner, even when requests arrive together |
| A room is free, but someone you need is in another meeting | Protect people's time as well as rooms |
| Rooms are booked and then nobody turns up | Ask for confirmation, and release the room if nobody answers |
| Meetings overrun into the next booking | Ask before the end: extend if the room is free, or end now |
| "Not available" is a dead end | Always answer with the next best options |
| Nobody knows how room time is used | Record real minutes per person, split into internal and client meetings |
| People live in chat, not in another web app | Bring booking to the chat, and let them ask in their own words |

The last row shaped the whole design. If chat and AI were going to book rooms too, the rules could not live in the web app.

## The solution

- **Book in three steps:** who and how long, then when, then details. Only times that suit the room *and* everyone invited are offered.
- **Confirm or release:** the host is asked "Are you using the room?" 15 minutes before the start. If nobody confirms, the room is released 15 minutes after the start.
- **Extend or end:** five minutes before the end the host can add 15 minutes or free the room.
- **Next best slot:** a refused booking comes back with ranked alternatives.
- **Chat:** a slash command, a rooms widget and reminder buttons that work inside Zoho Cliq.
- **AI agent:** "Book a room tomorrow at 3 for an hour with Ravi" becomes a checked, confirmed booking.
- **Admin:** rooms, holidays, fair-use limits, an activity log and utilisation reports.

| Day view | Reports |
|---|---|
| ![Day view with one column per room](docs/images/rooms.png) | ![Room time and utilisation report](docs/images/reports.png) |

| Booking flow | Phone |
|---|---|
| ![First step of the booking flow](docs/images/book.png) | <img src="docs/images/phone.png" alt="Home screen on a phone" width="260"> |

## Architecture

```mermaid
flowchart LR
  subgraph Channels
    WEB[Web app<br/>React]
    CHAT[Chat forms, widget<br/>and buttons]
    AGENT[AI agent<br/>in chat]
    MCPC[Any MCP client]
  end
  MCP[MCP server<br/>13 tools]
  API[booking_api<br/>identity, rules, slot lock,<br/>suggestions, audit]
  DB[(PostgreSQL<br/>unique slot keys)]
  OUT[[Notification outbox]]
  NOTI[notifier<br/>every minute, with retries]
  EXT[Chat, email, calendar,<br/>online meeting, CRM]

  WEB --> API
  CHAT --> API
  AGENT -- OpenAPI tools --> API
  MCPC --> MCP --> API
  API --> DB
  API --> OUT --> NOTI --> EXT
```

`booking_api` is the only component that decides anything. The channels are thin: they collect input, call the API and show the answer. That is why the MCP server and the agent could be added without changing a single booking rule.

It runs on Zoho Catalyst as six serverless functions, with PostgreSQL for storage. Details and trade-offs are in [docs/architecture.md](docs/architecture.md).

## AI layer: MCP server and agent

An AI agent that can change other people's calendars needs firm limits. I treated the model as an untrusted client with good language skills.

- **Tools match real tasks.** The [MCP server](functions/mcp_booking) has 13 tools, such as `check_availability`, `book_room` and `reschedule_booking`. No admin action is exposed.
- **The model never says who is asking.** Identity comes from the authenticated request. No tool has a "book as" field, and a test fails if one is ever added.
- **It asks before it books.** The booking tools tell the agent to show the exact details and wait for a clear "yes".
- **A conflict is an answer.** When a slot is taken, the tool returns alternatives and the next step, so the agent offers options instead of reporting an error.
- **The API checks everything again.** If the model gets something wrong, the API still refuses it.

The agent has two ways in. MCP clients use the MCP server. The chat agent runs in Zia Agent Studio, which had no MCP client when I built this, so I described the same API as [OpenAPI tools](docs/zia-booking-tools.openapi.yaml).

Testing the agent in a real chat exposed an identity flaw that unit tests could not. [docs/ai-agent.md](docs/ai-agent.md) covers what I found and how I redesigned around it.

## Engineering decisions

| Decision | Why |
|---|---|
| The database is the lock | Every 15-minute slot is a row with a unique key. "Check, then insert" can lose a race; a unique index can't. |
| People are locked the same way | One person can't be in two meetings, even when two bookings land at the same instant. |
| Messages go through an outbox | A chat or calendar outage never fails a booking. Each step is recorded, so a retry doesn't repeat finished steps. |
| Storage sits behind one interface | The data moved from a relational store to NoSQL to PostgreSQL without changing the booking code. |
| Rules live only in the API | Three channels and an AI agent can't drift apart. |

The tests include 20 different people racing for one slot: exactly one wins and 19 are told it's taken.

## Run it

You can try the whole web app with sample data. No account or server is needed:

```bash
cd app
npm install
npm run dev:mock      # http://localhost:5173/app/
```

Sign in as the admin or as an employee. Open two tabs to compete for the same slot. Demo mode uses a simplified copy of the rules; the real lock is in `booking_api`.

Run the tests (Node 22 or later), for example:

```bash
cd functions/booking_api && npm install && npm test
cd ../mcp_booking && npm install && npm test
```

There are 318 tests across the web app and the six functions. The API, notifier and directory-sync suites run a second time against the NoSQL backend. To deploy your own copy, see [docs/setup.md](docs/setup.md).

## Project layout

```
app/                    React + Vite web app
functions/
  booking_api/          The API: identity, rules, slot lock, suggestions, reports
  mcp_booking/          MCP server over the API (Streamable HTTP, stateless)
  notifier/             Outbox delivery, reminders, auto-release, nightly backup
  scheduled_reports/    Weekly and monthly report emails
  sync_users/           Nightly directory sync, and cleanup when someone leaves
  user_validation/      Limits sign-up to company email addresses
docs/                   Architecture, AI agent, setup, API reference
```

## Status

| Part | State |
|---|---|
| Web app, API, notifier, chat forms and buttons | Built and deployed |
| MCP server | Built, tested, and checked end to end in a development environment |
| AI agent in chat | Working for a single user, including a real booking made from a conversation |
| AI agent for a whole organisation | Per-user sign-in is built and tested in code. It still needs a live test with a second user. |
