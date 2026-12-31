// Zoho CRM: search Accounts so client meetings are linked to the real customer record.
const { zohoFetch } = require('../lib/zoho');

// CRM scopes may live in their own Catalyst connection (CRM_CONNECTION); unset = the default connection.
const zoho = (app, url, options = {}) => zohoFetch(app, url, { ...options, connection: process.env.CRM_CONNECTION });

const enabled = () => process.env.CRM_ENABLED === 'true';
const api = () => process.env.CRM_API || 'https://www.zohoapis.in/crm/v6';

async function searchAccounts(app, q) {
  const word = String(q || '').trim();
  if (!enabled()) return { enabled: false, accounts: [] };
  if (word.length < 2) return { enabled: true, accounts: [] };
  const res = await zoho(app, `${api()}/Accounts/search?word=${encodeURIComponent(word)}&fields=Account_Name,Billing_City&per_page=10`);
  return {
    enabled: true,
    accounts: (res.data || []).map((a) => ({ id: String(a.id), name: a.Account_Name, city: a.Billing_City || '' })),
  };
}

module.exports = { searchAccounts, enabled };
