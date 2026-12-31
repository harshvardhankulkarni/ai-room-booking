const { zohoFetch } = require('../zoho');

// Front desk: client visits are posted to a Cliq channel (e.g. #reception) so visitors are expected.
const channel = () => process.env.RECEPTION_CHANNEL || '';
const enabled = () => process.env.CLIQ_ENABLED === 'true' && Boolean(channel());

async function post(app, text) {
  if (!enabled()) return;
  await zohoFetch(app, `${process.env.CLIQ_API || 'https://cliq.zoho.in/api/v2'}/channelsbyname/${encodeURIComponent(channel())}/message`, {
    method: 'POST', body: JSON.stringify({ text }),
  });
}

module.exports = { enabled, post };
