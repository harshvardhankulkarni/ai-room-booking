// Zoho API calls authorized by a Catalyst Connection (console → Connections). Catalyst keeps the
// OAuth token and refreshes it, so no client id, secret or refresh token lives in the functions.
// Default connection: ZOHO_CONNECTION (zoho_cliq: Cliq + Calendar scopes). A caller can pass
// options.connection to use another one, e.g. CRM or Zoho Meeting scopes in their own connection.
// options.auth ({ headers }) is a person's own access token (see zohoUserAuth.js) and replaces the connection.
const defaultConnection = () => process.env.ZOHO_CONNECTION || 'zoho_cliq';

async function zohoFetch(app, url, options = {}) {
  const { connection, auth, headers, ...init } = options;
  const credentials = auth || await app.connections().getConnectionCredentials(connection || defaultConnection());
  const res = await fetch(url, {
    ...init,
    headers: { ...credentials.headers, 'Content-Type': 'application/json', ...(headers || {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${init.method || 'GET'} ${url.split('?')[0]} → ${res.status}: ${text.slice(0, 300)}`);
  try {
    return text ? JSON.parse(text) : {};
  } catch (e) {
    return {};
  }
}

module.exports = { zohoFetch };
