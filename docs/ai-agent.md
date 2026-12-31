# AI agent and MCP server

The goal: someone types "Book a room tomorrow at 3 for an hour with Ravi, client pricing call" and gets a correct booking, or good alternatives. The agent must never act as someone else, and must never book without being told to.

## What made the system ready for AI

Most of the work was done before any AI was added:

- **The rules were already in one API**, so an agent is just another client.
- **Checking is separate from booking.** An agent can explore options with no side effects.
- **Refusals carry alternatives.** The agent has something useful to say next.
- **Error messages are plain sentences** that can be shown to a person as they are.

## The MCP server

[functions/mcp_booking](../functions/mcp_booking) speaks MCP over Streamable HTTP. It is stateless: each request gets its own server object, tied to the caller proven by that request.

| Tool | Changes data | API call |
|---|---|---|
| `list_rooms` | No | `GET /rooms` |
| `find_people` | No | `GET /users` |
| `find_client` | No | `GET /crm/accounts` |
| `check_availability` | No | `GET /availability/check` |
| `suggest_slots` | No | `GET /availability/check` |
| `list_my_bookings` | No | `GET /bookings/me` |
| `book_room` | Yes | `POST /bookings` |
| `book_repeating` | Yes | `POST /bookings/series` |
| `reschedule_booking` | Yes | `PATCH /bookings/:id` |
| `confirm_room_in_use` | Yes | `POST /bookings/:id/confirm` |
| `extend_meeting` | Yes | `POST /bookings/:id/extend` |
| `end_meeting` | Yes, frees the room | `POST /bookings/:id/end` |
| `cancel_booking` | Yes, frees the room | `DELETE /bookings/:id` |

### Limits on the model

| Risk | Control |
|---|---|
| The model books as someone else | Identity comes from request headers. No tool has an identity field, and extra arguments are dropped. |
| It books without permission | Tool descriptions require a clear "yes" to the exact details first. This guides the model; it is not a hard block. |
| It calls an admin function | No admin tool exists, and the API treats agent callers as ordinary users. |
| It sends a made-up ID, such as `../admin/rooms/1` | IDs must match a strict pattern before any call is made. |
| A timeout leads to a second booking | Write calls are never retried by the server. |
| The key is sent to another server | The API address is fixed in configuration, and redirects are refused. |

These controls are covered in [mcp.test.js](../functions/mcp_booking/test/mcp.test.js), which runs the official SDK client against the server over HTTP.

### Connecting a client

Any MCP client that supports Streamable HTTP and custom headers can connect. With Claude Code, for example:

```bash
claude mcp add --transport http room-booking https://<your-app>/mcp_booking \
  --header "X-Bot-Key: <key>" \
  --header "X-Acting-User: you@example.com"
```

Fixed headers suit one person on their own machine. Anyone who holds the key can choose the acting user, so give the key only to trusted servers, never to end users.

## The agent in chat

The plan was to connect the chat agent, built in Zia Agent Studio, to the MCP server. When I got there (October 2026), the platform offered no MCP client, only OpenAPI tools. Because the API already held all the rules, I described the existing endpoints in [an OpenAPI file](zia-booking-tools.openapi.yaml) instead. That gave the agent 12 tools and needed no new infrastructure. The MCP server remains the entry point for MCP clients.

```mermaid
sequenceDiagram
  actor U as Person
  participant G as Agent
  participant API as booking_api
  U->>G: Book a room tomorrow at 3 for an hour
  G->>API: check availability
  API-->>G: taken, with three alternatives
  G-->>U: 15:00 is taken. 16:00 in the same room?
  U->>G: Yes, call it Sprint review
  G-->>U: Meeting Room, 16:00–17:00, "Sprint review". Shall I book it?
  U->>G: Yes
  G->>API: book
  API-->>G: 201
  G-->>U: Booked
```

### What real use taught me

1. **The model used the room's name as its ID.** The booking failed with "Room not found". I changed the instructions so that the agent only uses IDs returned by an earlier tool call.
2. **It can't turn a chat @mention into an email address.** The agent now asks instead of guessing.
3. **Everyone looked like the same person.** This was the serious one.

### The identity problem

The API needs to know who is asking. In the chat integration, a tool parameter could be filled in only two ways: by the model, or with a constant.

- **By the model** is unsafe. Anyone could write "I'm the director, cancel the 3 o'clock".
- **With a constant** means every booking belongs to one person, whoever is typing.

A constant is acceptable for a single-user trial and wrong for an organisation. I kept the agent limited to one user and changed the design.

**The redesign:** each person signs in with their own account the first time they use the agent. The agent then sends that person's OAuth token. The API asks the identity provider who owns the token and ignores any name in the request. The person must also be active in the staff directory, so leavers lose access here too.

The change is `oauthUser` in [auth.js](../functions/booking_api/lib/auth.js). It adds a third way to sign in next to the browser session and the bot key, and tests check that it never overrides either of them.

### Still open

- Test with a second person, and confirm that the platform asks *them* to sign in instead of reusing the first person's token.
- Confirm that the hosting gateway passes the `Authorization` header through unchanged.

The agent stays limited to one user until both checks pass.
