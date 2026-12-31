// Catalyst Authentication → Whitelisting → Custom User Validation.
// Only Zoho accounts from the organization's domain may sign up; everyone else is rejected.
const catalyst = require('zcatalyst-sdk-node');

const domains = (process.env.ALLOWED_DOMAINS || 'example.com').split(',').map((d) => d.trim().toLowerCase());

module.exports = (context, basicIO) => {
  const app = catalyst.initialize(context);
  const request = app.userManagement().getSignupValidationRequest(basicIO);
  const details = (request && request.user_details) || {};
  const email = String(details.email_id || '').toLowerCase();

  if (email && domains.includes(email.split('@')[1])) {
    basicIO.write(JSON.stringify({
      status: 'success',
      user_details: {
        first_name: details.first_name,
        last_name: details.last_name,
        email_id: details.email_id,
        role_identifier: 'App User',
      },
    }));
  } else {
    basicIO.write(JSON.stringify({ status: 'failure' }));
  }
  context.close();
};
