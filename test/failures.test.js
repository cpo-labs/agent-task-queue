import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyFailure } from '../src/failures.js';

const cases = {
  setup: [
    'Not logged in · Please run /login',
    'Invalid API key · Fix external API key',
    'Credit balance is too low',
    "You've hit your monthly spend limit",
    'This organization has been disabled',
    "error: unknown option '--max-budget-usd'",
  ],
  limit: [
    "You've hit your session limit · resets 3:45pm",
    "You've hit your Opus limit",
    'Claude usage limit reached',
    'error_max_budget_usd',
  ],
  transient: [
    'API Error: 500 Internal server error',
    'API Error: Repeated 529 Overloaded errors',
    'API Error: Request rejected (429)',
    'Request timed out',
    'Connection closed mid-response',
    'connect ECONNREFUSED 127.0.0.1:443',
  ],
  permanent: ['error_max_turns', 'the agent exited with code 1', 'Prompt is too long', ''],
};
for (const [kind, messages] of Object.entries(cases)) {
  for (const message of messages) {
    test(`${kind}: ${message || '(no message)'}`, () => assert.equal(classifyFailure(message), kind));
  }
}
