'use strict';

/**
 * mcp_booking — MCP server (Streamable HTTP) over booking_api, for any MCP client.
 * Design: docs/ai-agent.md.
 *
 *   MCP client ──HTTP──► this function ──X-Bot-Key / X-Acting-User / X-Client: mcp──► booking_api
 *
 * Stateless: every POST gets a fresh McpServer + transport bound to the caller authenticated from
 * that request's headers (lib/auth.js), so one request can never act with another request's identity,
 * and nothing depends on which Catalyst instance serves the next call.
 *
 * Routes (relative to /server/mcp_booking):
 *   POST /  or  /mcp   MCP JSON-RPC (initialize, tools/list, tools/call, ...)
 *   GET  /health       liveness, no auth, no data
 */
const crypto = require('crypto');
const express = require('express');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const config = require('./lib/config');
const { authenticate } = require('./lib/auth');
const { bookingApi, resolveBaseUrl } = require('./lib/bookingApi');
const { registerTools } = require('./lib/tools');

const SERVER_INFO = { name: 'room-booking', version: '1.0.0' };
const INSTRUCTIONS = 'Books conference rooms for the signed-in user. The user is always the organizer; '
  + 'you cannot act for anyone else. Always confirm booking details with an explicit yes before book_room, '
  + 'book_repeating or reschedule_booking. When a result has conflict=true, offer its suggestions.';

const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function sendJson(res, status, body, extra = {}) {
  if (res.headersSent) return;
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json', ...extra });
  res.end(JSON.stringify(body));
}

// JSON-RPC shaped error, as MCP clients expect from the endpoint.
const rpcError = (res, status, message, code = -32000, extra) => sendJson(res, status, { jsonrpc: '2.0', error: { code, message }, id: null }, extra);

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(Object.assign(new Error('Request body too large'), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// Catalyst strips /server/mcp_booking before calling us; `catalyst serve` setups may not. Accept both.
function routeOf(url) {
  const p = String(url || '/').split('?')[0].replace(/^\/server\/mcp_booking/, '').replace(/\/+$/, '');
  return p || '/';
}

const log = (entry) => console.log(JSON.stringify({ fn: 'mcp_booking', ...entry }));

async function handleMcp(req, res, cfg, requestId) {
  if (req.method !== 'POST') {
    // Stateless server: no standalone SSE stream (GET) and no sessions to delete (DELETE).
    return rpcError(res, 405, 'Method not allowed', -32000, { Allow: 'POST' });
  }

  // --- The one and only identity check, before any MCP message is parsed or any tool can run. ---
  const auth = authenticate(req, cfg);
  if (!auth.ok) {
    log({ request_id: requestId, event: 'auth_rejected', status: auth.status, reason: auth.error });
    return rpcError(res, auth.status, auth.error, -32001);
  }
  const { caller } = auth;

  const baseUrl = resolveBaseUrl(cfg, req);
  if (!baseUrl) return rpcError(res, 503, 'MCP server is not configured (BOOKING_API_URL missing)');

  let body;
  try {
    const raw = await readBody(req, cfg.MAX_BODY_BYTES);
    body = raw ? JSON.parse(raw) : undefined;
  } catch (err) {
    return err.status === 413 ? rpcError(res, 413, err.message) : rpcError(res, 400, 'Parse error: invalid JSON', -32700);
  }

  const api = bookingApi({
    baseUrl,
    botKey: cfg.BOT_API_KEY,
    actingUser: caller.email,
    requestId,
    timeoutMs: cfg.UPSTREAM_TIMEOUT_MS,
  });

  const server = new McpServer(SERVER_INFO, { instructions: INSTRUCTIONS });
  registerTools(server, api);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => {
    transport.close().catch(() => {});
    server.close().catch(() => {});
  });

  const calls = (Array.isArray(body) ? body : [body]).filter(Boolean).map((m) => (m.method === 'tools/call' ? (m.params || {}).name : m.method));
  log({
    request_id: requestId, event: 'mcp_request', acting_user: caller.email, client: caller.client, calls,
  });

  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
  return undefined;
}

// Catalyst's Advanced I/O routing/build pipeline is set up for the Express template (same as
// booking_api). No body-parsing middleware here — handleMcp/readBody need the raw byte stream.
async function rawHandler(req, res) {
  const requestId = String(req.headers['x-request-id'] || '').slice(0, 64) || crypto.randomUUID();
  const started = Date.now();
  res.on('finish', () => log({
    request_id: requestId, event: 'done', status: res.statusCode, ms: Date.now() - started,
  }));
  try {
    const route = routeOf(req.url);
    if (route === '/health' && req.method === 'GET') return sendJson(res, 200, { ok: true, server: SERVER_INFO });
    if (route === '/' || route === '/mcp') return await handleMcp(req, res, config.load(), requestId);
    return sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    log({ request_id: requestId, event: 'error', error: String((err && err.stack) || err) });
    return rpcError(res, 500, 'Internal server error', -32603);
  }
}

const app = express();
app.use(rawHandler);

module.exports = app;
module.exports.routeOf = routeOf;
