// Catalyst Mail (needs MAIL_FROM to be a verified sender in Catalyst console → Mail).
const enabled = () => process.env.MAIL_ENABLED === 'true' && Boolean(process.env.MAIL_FROM);

async function send(app, toEmails, subject, html) {
  if (!enabled() || !toEmails.length) return;
  await app.email().sendMail({
    from_email: process.env.MAIL_FROM,
    to_email: toEmails,
    subject,
    content: html,
    html_mode: true,
  });
}

module.exports = { enabled, send };
