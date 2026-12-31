# Setup

To look around, you only need the demo:

```bash
cd app && npm install && npm run dev:mock      # http://localhost:5173/app/
```

The rest of this page is for deploying your own copy to [Zoho Catalyst](https://catalyst.zoho.com). The defaults use the India data centre (`.in` addresses).

## 1. Replace the placeholders

| Placeholder | Replace with | Where |
|---|---|---|
| `example.com` | Your email domain | `functions/*/catalyst-config.json`, each `runtimeConfig.js`, `app/src/signupReply.js` |
| `your-app` | Your Catalyst app address | The same config files, `email-templates/`, the OpenAPI file |
| `asha.rao@…`, `maya.iyer@…` | Your own test accounts | `functions/mcp_booking/catalyst-config.json`, each `runtimeConfig.js` |

`runtimeConfig.js` is copied into four functions. Keep the copies identical; a test checks this.

## 2. Sign-in

In the Catalyst console, under **Authentication**:

1. Turn on native authentication, and set the page after login to `/app/index.html`.
2. Turn on public sign-up, with `user_validation` as the custom validation function.
3. Give administrators the **App Administrator** role.

## 3. Storage

Set `DATABASE_URL` to use PostgreSQL. The bundled certificate is for Supabase. `schemaSql()` in `pgStore.js` returns the table and index definitions.

Without `DATABASE_URL`, the app uses one Catalyst NoSQL table named `RoomBooking`, with string keys `pk` and `sk`.

Keep secrets outside the project, in `~/.roombooking/secrets.json`:

```json
{ "DATABASE_URL": "postgresql://user:password@host:6543/postgres" }
```

## 4. Integrations (optional)

Create Catalyst Connections for the services you want. Catalyst stores and refreshes their tokens.

| Service | Connection name | Turned on by |
|---|---|---|
| Zoho Cliq (chat, staff directory) | `zoho_cliq` | `CLIQ_ENABLED` |
| Zoho Calendar | `zoho_calender` | `CALENDAR_ENABLED` |
| Zoho Meeting | `zohomeetings` | `MEETING_ENABLED` |
| Zoho CRM | Set in `CRM_CONNECTION` | `CRM_ENABLED` |
| Email | None; needs a verified sender | `MAIL_ENABLED`, `MAIL_FROM` |

## 5. Bots, agents and MCP

1. Create a long random key. Store it as `bot_api_key` in the `Settings` table, or as `BOT_API_KEY` on `booking_api`.
2. Set `BOT_API_KEY` on `mcp_booking` to the same value. Set `MCP_CLIENT_KEY` as well if MCP clients should use a different key.
3. Set `BOOKING_API_URL` on `mcp_booking`.
4. If your project uses the API Gateway, add a route for `mcp_booking`.

While testing, `MCP_ALLOWED_USERS` limits the MCP server to the people you list.

## 6. Deploy

```bash
npm install -g zcatalyst-cli
catalyst init                                  # keep the existing catalyst.json and functions
(cd app && npm install && npm run build)       # builds into client/
node scripts/deploy.js                         # everything except the MCP server
node scripts/deploy.js functions:mcp_booking   # the MCP server
```

Run `npm install` in each folder under `functions/` first. Then create the schedules: `notifier` every minute, `sync_users` nightly and `scheduled_reports` daily at 09:00.

Catalyst hosting serves only real files. Add an API Gateway route to `/app/index.html` for each page address: `/app/schedule`, `/app/meetings`, `/app/reports`, `/app/help`, `/app/admin` and `/app/admin/{section}`.

## Main settings

| Setting | Default | Meaning |
|---|---|---|
| `OFFICE_START`, `OFFICE_END` | 09:00, 20:00 | Bookable hours |
| `MIN_DURATION_MINUTES`, `MAX_DURATION_MINUTES` | 15, 120 | Meeting length |
| `MAX_ADVANCE_DAYS` | 90 | How far ahead people can book |
| `WORK_DAYS` | 1,2,3,4,5 | Monday to Friday |
| `REMINDER_MINUTES` | 15 | When "Are you using the room?" is sent |
| `AUTO_RELEASE_MINUTES` | 15 | Release an unconfirmed room this long after the start; 0 turns it off |
| `END_PROMPT_MINUTES` | 5 | When "Still going?" is sent |
| `MAX_HOURS_PER_WEEK`, `MAX_FUTURE_BOOKINGS` | 0, 0 | Fair-use limits; 0 turns them off |

The endpoints are listed in [api.md](api.md).
