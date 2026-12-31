const { zohoFetch } = require('../zoho');

const api = () => process.env.CLIQ_API || 'https://cliq.zoho.in/api/v2';
const enabled = () => process.env.CLIQ_ENABLED === 'true';

/**
 * DM each recipient. With a bot (CLIQ_BOT), users with a known Zoho user id get the message
 * from the bot; everyone else, or everyone when no bot is set up or the bot call fails,
 * gets a direct chat message (by email) from the connection's account.
 * recipients: [{ email, zuid }]; extra: optional Cliq message fields such as `buttons`.
 */
// Post a card; if Cliq rejects the card layout (4xx), send the same message as plain text.
async function post(app, url, text, extra, fields = {}) {
  try {
    await zohoFetch(app, url, { method: 'POST', body: JSON.stringify({ text, ...extra, ...fields }) });
  } catch (e) {
    if (!Object.keys(extra).length || !/→ 4\d\d:/.test(String(e && e.message))) throw e;
    console.warn('Cliq refused the card, sending plain text:', e.message);
    await zohoFetch(app, url, { method: 'POST', body: JSON.stringify({ text, ...fields }) });
  }
}

async function sendDM(app, recipients, text, extra = {}) {
  if (!enabled() || !recipients.length) return;
  const bot = process.env.CLIQ_BOT;
  const viaBot = bot ? recipients.filter((r) => r.zuid) : [];
  let direct = recipients.filter((r) => !viaBot.includes(r));
  if (viaBot.length) {
    try {
      await post(app, `${api()}/bots/${encodeURIComponent(bot)}/message`, text, extra, { userids: viaBot.map((r) => r.zuid).join(',') });
    } catch (e) {
      console.warn(`Cliq bot "${bot}" unavailable, sending directly instead:`, e && e.message);
      direct = recipients;
    }
  }
  for (const r of direct) {
    await post(app, `${api()}/buddies/${encodeURIComponent(r.email)}/message`, text, extra);
  }
}

module.exports = { sendDM, enabled };
