/**
 * booking_api responses → MCP tool results. The JSON body is passed through as text so the agent sees
 * exactly what the web app and the forms bot see.
 */
const text = (obj) => ({ type: 'text', text: JSON.stringify(obj, null, 2) });

const ok = (data) => ({ content: [text(data)] });

const fail = (status, data) => ({
  isError: true,
  content: [text({ ok: false, status, error: (data && data.error) || `Request failed (HTTP ${status})`, ...(data || {}) })],
});

const CONFLICT_HINT = 'The slot is taken. Do not retry the same time. Show the user these suggestions '
  + '(room, date, start–end) and ask which one they want; book it only after they confirm.';

/**
 * A 409 from booking_api is an expected outcome, not a crash: it carries `suggestions`.
 * Surfaced as a normal result so the agent offers the alternatives instead of just reporting failure.
 */
function fromApi({ status, data }) {
  if (status >= 200 && status < 300) return ok(data);
  if (status === 409) {
    return ok({
      ok: false,
      conflict: true,
      error: (data && data.error) || 'That time is not available',
      suggestions: (data && data.suggestions) || [],
      ...(data && data.skipped ? { skipped: data.skipped } : {}),
      next_step: CONFLICT_HINT,
    });
  }
  return fail(status, data);
}

module.exports = {
  ok, fail, fromApi, CONFLICT_HINT,
};
