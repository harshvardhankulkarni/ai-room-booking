// Non-secret settings for each Catalyst environment. Catalyst's Production environment starts with an
// empty function environment, so without these the notifier would run with Cliq, Calendar and Meeting
// off. A value set in the console (or by catalyst-config.json in Development) always wins.
// Secrets (DATABASE_URL, bot key) are never here. The same file is copied into every function.
const COMMON = {
  ALLOWED_DOMAINS: 'example.com',
  ZOHO_CONNECTION: 'zoho_cliq',
  CLIQ_ENABLED: 'true',
  CLIQ_API: 'https://cliq.zoho.in/api/v2',
  CLIQ_BOT: 'roombot',
  CLIQ_REPLY_FUNCTION: 'roombookingreply',
  CLIQ_FUNCTION_OWNER: 'asha.rao@example.com',
  CALENDAR_ENABLED: 'true',
  CALENDAR_API: 'https://calendar.zoho.in/api/v1',
  CALENDAR_CONNECTION: 'zoho_calender',
  MEETING_ENABLED: 'true',
  MEETING_API: 'https://meeting.zoho.in/api/v2',
  MEETING_CONNECTION: 'zohomeetings',
  MAIL_ENABLED: 'false',
  CRM_ENABLED: 'false',
  CRM_API: 'https://www.zohoapis.in/crm/v6',
  REMINDER_MINUTES: '15',
  END_PROMPT_MINUTES: '5',
  AUTO_RELEASE_MINUTES: '15',
  CONFIRM_EVERY_MINUTES: '5',
  RECEPTION_DIGEST_TIME: '08:30',
  OFFICE_START: '09:00',
  OFFICE_END: '20:00',
  WORK_DAYS: '1,2,3,4,5',
  WORKING_SATURDAYS: 'none', // no working Saturdays
};
const BY_ENVIRONMENT = {
  Development: {
    APP_URL: 'https://your-app.development.catalystserverless.in/app/',
    PG_SCHEMA: 'roombooking',
    // Cliq /bookroom and widget: test accounts only while testing in Development.
    CLIQ_ALLOWED_USERS: 'asha.rao@example.com,maya.iyer@example.com',
    // Failure alerts (Cliq): test account only in Development. Production: every App Administrator.
    ALERT_EMAILS: 'asha.rao@example.com',
    // Nightly Stratus backup: set BACKUP_BUCKET (e.g. roombooking-backups) once the bucket exists.
  },
  Production: {
    APP_URL: 'https://your-app.catalystserverless.in/app/',
    PG_SCHEMA: 'roombooking_prod',
  },
};

/** Fill missing settings for the environment Catalyst reports. Returns the environment, or null off-Catalyst. */
function applyRuntimeConfig(app) {
  const env = app && app.config && app.config.environment;
  if (!env) return null; // tests and local scripts: leave process.env alone
  const name = /prod/i.test(env) ? 'Production' : 'Development';
  const values = { ...COMMON, ...BY_ENVIRONMENT[name], CATALYST_ENVIRONMENT: name };
  for (const [k, v] of Object.entries(values)) {
    if (process.env[k] === undefined || process.env[k] === '') process.env[k] = v;
  }
  return name;
}

module.exports = { applyRuntimeConfig, COMMON, BY_ENVIRONMENT };
