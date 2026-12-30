// Sorts a failed agent call by what should happen next. The patterns follow the
// messages in https://code.claude.com/docs/en/errors

/**
 * - setup:     no task can run until a person fixes it. Stop, keep the task.
 * - limit:     the usage limit is reached. Stop or pause, keep the task.
 * - transient: likely gone in a minute. Retry a few times.
 * - permanent: everything else. The task goes to failed/.
 * @typedef {'setup'|'limit'|'transient'|'permanent'} FailureKind
 */

// Order matters: "monthly spend limit" needs a person, a session limit only needs time.
/** @type {[FailureKind, RegExp[]][]} */
const PATTERNS = [
  ['setup', [
    /not logged in|run \/login|sign in again|login expired/i,
    /invalid api key|invalid auth token|authentication|unauthorized|\b401\b/i,
    /credit balance|usage credits|payment required|\b402\b/i,
    /spend limit|shared budget|group's budget|usage is paused/i,
    /(organization|account).{0,30}(disabled|suspended)/i,
    /cannot start the agent|unknown option/i,
  ]],
  ['limit', [
    /hit your .{0,30}limit/i,
    /(usage|session|weekly|5-hour) limit/i,
    /error_max_budget_usd/i,
  ]],
  ['transient', [
    /rate.?limit|too many requests|temporarily limiting|\b429\b/i,
    /overloaded|high load|\b529\b/i,
    /API Error:\D{0,20}5\d\d|internal server error|service unavailable|bad gateway/i,
    /timed? ?out|timeout|no response from api/i,
    /(connection|response).{0,20}(lost|closed|stalled|stopped|malformed|incomplete)/i,
    /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|EPIPE|socket hang up|fetch failed|unable to connect/i,
  ]],
];

/** @param {string} message @returns {FailureKind} */
export function classifyFailure(message) {
  const match = PATTERNS.find(([, patterns]) => patterns.some((pattern) => pattern.test(message)));
  return match ? match[0] : 'permanent';
}
