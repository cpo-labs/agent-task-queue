// Plays back scripted turns for the tests. Arguments: <script.json> and then
// whatever the runner passes to `claude`. Every call is recorded in calls.jsonl.

import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const [scriptFile, ...args] = process.argv.slice(2);
const prompt = readFileSync(0, 'utf8');
const call = args.includes('--no-session-persistence') ? 'check' : 'work';

const script = JSON.parse(readFileSync(scriptFile, 'utf8'));
const turn = script[call]?.shift() ?? { text: call === 'check' ? '{"taskq":"verdict","met":true}' : 'Finished.' };
writeFileSync(scriptFile, JSON.stringify(script));
appendFileSync(
  join(dirname(scriptFile), 'calls.jsonl'),
  `${JSON.stringify({ call, args, prompt, cwd: process.cwd(), env: Object.keys(process.env) })}\n`,
);

if (turn.write) writeFileSync(turn.write, 'written by the agent\n');
if (turn.hang) setInterval(() => {}, 1_000);
else {
  if (turn.stderr) process.stderr.write(turn.stderr);
  if (turn.text !== undefined || turn.error !== undefined) {
    process.stdout.write(`${JSON.stringify({
      type: 'result',
      subtype: turn.subtype ?? 'success',
      is_error: turn.error !== undefined,
      result: turn.error ?? turn.text,
      total_cost_usd: turn.cost ?? 0,
      permission_denials: turn.denied ?? [],
    })}\n`);
  }
  process.exitCode = turn.exit ?? 0;
}
