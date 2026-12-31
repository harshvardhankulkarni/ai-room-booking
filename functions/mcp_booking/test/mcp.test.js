// End to end over real HTTP: the SDK's MCP client → this function → a fake booking_api.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const handler = require('../index');
const { TOOL_NAMES } = require('../lib/tools');

const KEY = 'test-bot-key-0123456789';
const listen = (fn) => new Promise((resolve) => {
  const s = http.createServer(fn).listen(0, '127.0.0.1', () => resolve(s));
});

let upstream;
let mcp;
let calls = [];
let reply = () => [200, { ok: true }];

test.before(async () => {
  console.log = () => {}; // quiet the JSON request logs
  upstream = await listen((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const call = {
        method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : undefined,
      };
      calls.push(call);
      const [status, data] = reply(call);
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    });
  });
  process.env.BOT_API_KEY = KEY;
  process.env.BOOKING_API_URL = `http://127.0.0.1:${upstream.address().port}/server/booking_api`;
  process.env.ALLOWED_DOMAINS = 'example.com';
  mcp = await listen(handler);
});
test.after(() => { upstream.close(); mcp.close(); });
test.beforeEach(() => {
  calls = [];
  reply = () => [200, { ok: true }];
  delete process.env.MCP_ALLOWED_USERS;
});

async function connect(headers) {
  const client = new Client({ name: 'test', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${mcp.address().port}/mcp`), { requestInit: { headers } });
  await client.connect(transport);
  return client;
}
const asUser = (email = 'asha.rao@example.com') => connect({ 'X-Bot-Key': KEY, 'X-Acting-User': email, 'X-Client': 'zia' });
const parse = (r) => JSON.parse(r.content[0].text);

test('lists exactly the 13 tools, none with an identity argument', async () => {
  const client = await asUser();
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [...TOOL_NAMES].sort());
  for (const t of tools) {
    const props = Object.keys((t.inputSchema && t.inputSchema.properties) || {});
    assert.ok(!props.some((p) => /acting|user|organi[sz]er|booked_by|on_behalf|email/i.test(p)), `${t.name}: ${props}`);
  }
  const book = tools.find((t) => t.name === 'book_room');
  assert.match(book.description, /explicitly\s+answered YES/);
  await client.close();
});

test('identity comes from the request headers, X-Client is mcp, extra args are dropped', async () => {
  const client = await asUser('maya.iyer@example.com');
  await client.callTool({
    name: 'book_room',
    arguments: {
      room_id: '123', date: '2030-01-07', start: '15:00', duration_minutes: 60, title: 'Northwind pricing',
      meeting_type: 'CLIENT', client_name: 'Northwind', purpose: 'Pricing', participants: ['ravi@example.com'],
      acting_user: 'ceo@example.com', organizer_email: 'ceo@example.com',
    },
  });
  const [c] = calls;
  assert.equal(c.method, 'POST');
  assert.equal(c.url, '/server/booking_api/bookings');
  assert.equal(c.headers['x-acting-user'], 'maya.iyer@example.com');
  assert.equal(c.headers['x-bot-key'], KEY);
  assert.equal(c.headers['x-client'], 'mcp');
  assert.equal(c.body.acting_user, undefined);
  assert.equal(c.body.organizer_email, undefined);
  assert.deepEqual(c.body.participants, ['ravi@example.com']);
  await client.close();
});

test('409 from POST /bookings surfaces the suggestions', async () => {
  const suggestions = [{ room_id: '123', date: '2030-01-07', start: '16:00', end: '17:00', label: '60 min later' }];
  reply = () => [409, { error: 'Meeting Room is booked 15:00–16:00 by Amit', suggestions }];
  const client = await asUser();
  const r = await client.callTool({
    name: 'book_room',
    arguments: {
      room_id: '123', date: '2030-01-07', start: '15:00', duration_minutes: 60, title: 'x', meeting_type: 'INTERNAL', purpose: 'y',
    },
  });
  const out = parse(r);
  assert.equal(out.conflict, true);
  assert.deepEqual(out.suggestions, suggestions);
  assert.match(out.next_step, /suggestions/);
  await client.close();
});

test('each tool hits the right endpoint and method', async () => {
  const client = await asUser();
  const cases = [
    ['list_rooms', {}, 'GET', '/rooms'],
    ['find_people', { query: 'ravi' }, 'GET', '/users?q=ravi'],
    ['check_availability', { date: '2030-01-07', duration_minutes: 60, start: '10:00', participants: ['a@example.com', 'b@example.com'] },
      'GET', '/availability/check?date=2030-01-07&duration_minutes=60&start=10%3A00&participants=a%40example.com%2Cb%40example.com'],
    ['suggest_slots', { date: '2030-01-07', duration_minutes: 30, limit: 5 }, 'GET', '/availability/check?date=2030-01-07&duration_minutes=30&limit=5'],
    ['list_my_bookings', {}, 'GET', '/bookings/me'],
    ['cancel_booking', { booking_id: '42' }, 'DELETE', '/bookings/42'],
    ['cancel_booking', { booking_id: '42', whole_series: true }, 'DELETE', '/bookings/42?scope=series'],
    ['confirm_room_in_use', { booking_id: '42' }, 'POST', '/bookings/42/confirm'],
    ['extend_meeting', { booking_id: '42' }, 'POST', '/bookings/42/extend'],
    ['end_meeting', { booking_id: '42' }, 'POST', '/bookings/42/end'],
    ['reschedule_booking', { booking_id: '42', start: '11:00' }, 'PATCH', '/bookings/42'],
    ['book_repeating', {
      room_id: '1', date: '2030-01-07', start: '10:00', duration_minutes: 30, title: 't', meeting_type: 'INTERNAL', purpose: 'p', frequency: 'WEEKLY', count: 4,
    }, 'POST', '/bookings/series'],
    ['find_client', { query: 'northwind' }, 'GET', '/crm/accounts?q=northwind'],
  ];
  for (const [name, args, method, url] of cases) {
    calls = [];
    const r = await client.callTool({ name, arguments: args });
    assert.ok(!r.isError, `${name}: ${JSON.stringify(r)}`);
    assert.equal(calls.length, 1, name);
    assert.equal(calls[0].method, method, name);
    assert.equal(calls[0].url, `/server/booking_api${url}`, name);
  }
  assert.deepEqual(calls[0].body, undefined); // find_client: GET has no body
  await client.close();
});

test('book_repeating sends repeat: { frequency, count }; reschedule sends only changed fields', async () => {
  const client = await asUser();
  await client.callTool({
    name: 'book_repeating',
    arguments: {
      room_id: '1', date: '2030-01-07', start: '10:00', duration_minutes: 30, title: 't', meeting_type: 'INTERNAL', purpose: 'p', frequency: 'DAILY', count: 3,
    },
  });
  assert.deepEqual(calls[0].body.repeat, { frequency: 'DAILY', count: 3 });
  assert.equal(calls[0].body.frequency, undefined);
  calls = [];
  await client.callTool({ name: 'reschedule_booking', arguments: { booking_id: '42', room_id: '7' } });
  assert.deepEqual(calls[0].body, { room_id: '7' });
  await client.close();
});

test('bad ids are rejected before any call (no path injection)', async () => {
  const client = await asUser();
  const r = await client.callTool({ name: 'cancel_booking', arguments: { booking_id: '../admin/rooms/1' } });
  assert.equal(r.isError, true);
  assert.equal(calls.length, 0);
  await client.close();
});

test('upstream errors are tool errors, not crashes', async () => {
  reply = () => [400, { error: 'Purpose of the meeting is required' }];
  const client = await asUser();
  const r = await client.callTool({ name: 'cancel_booking', arguments: { booking_id: '42' } });
  assert.equal(r.isError, true);
  assert.match(parse(r).error, /Purpose/);
  await client.close();
});

async function post(headers) {
  const res = await fetch(`http://127.0.0.1:${mcp.address().port}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  return res.status;
}

test('auth is checked once at the door', async () => {
  assert.equal(await post({}), 401);
  assert.equal(await post({ 'X-Bot-Key': 'wrong', 'X-Acting-User': 'asha.rao@example.com' }), 401);
  assert.equal(await post({ 'X-Bot-Key': KEY }), 401);
  assert.equal(await post({ 'X-Bot-Key': KEY, 'X-Acting-User': 'someone@gmail.com' }), 403);
  process.env.MCP_ALLOWED_USERS = 'asha.rao@example.com';
  assert.equal(await post({ 'X-Bot-Key': KEY, 'X-Acting-User': 'ravi@example.com' }), 403);
  assert.equal(await post({ 'X-Bot-Key': KEY, 'X-Acting-User': 'asha.rao@example.com' }), 200);
  assert.equal(calls.length, 0); // nothing reached booking_api
});

test('fails closed without a configured key; health needs no auth', async () => {
  const saved = process.env.BOT_API_KEY;
  delete process.env.BOT_API_KEY;
  assert.equal(await post({ 'X-Bot-Key': '', 'X-Acting-User': 'asha.rao@example.com' }), 503);
  process.env.BOT_API_KEY = saved;
  const res = await fetch(`http://127.0.0.1:${mcp.address().port}/health`);
  assert.equal(res.status, 200);
});
