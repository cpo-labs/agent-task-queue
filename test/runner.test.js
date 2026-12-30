import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { readEvents, spentUsd } from '../src/events.js';
import { entry } from '../src/task.js';
import { flag, taskText, tempDir, until, workspace } from './helpers.js';

const ASK = 'I looked around.\n{"taskq":"ask","question":"Which format?","options":["CSV","JSON"]}';
const OPEN = '{"taskq":"verdict","met":false,"open":["no tests yet"]}';

/** @param {{ log: { kind: string }[] }} task */
const kinds = (task) => task.log.map(({ kind }) => kind);

test('a finished task ends in review, one after the other, with the report in the file', async (t) => {
  const { queue, run, calls, notices } = workspace(t, { work: [{ text: 'I did it.', denied: [{ tool_name: 'Bash', tool_input: { command: 'npm test' } }] }] });
  queue.add('a', taskText());
  queue.add('b', taskText());
  assert.equal(await run(), 'empty');

  assert.deepEqual(queue.list('review').map(({ id }) => id), ['a', 'b']);
  const task = queue.find('a');
  assert.deepEqual(kinds(task), ['result', 'check']);
  assert.equal(task.log[0].text, 'I did it.\n\nDenied by the permissions: Bash npm test');
  assert.deepEqual(calls().map(({ call }) => call), ['work', 'check', 'work', 'check']);
  assert.deepEqual(notices.map(({ event, task: id }) => [event, id]), [['review', 'a'], ['review', 'b']]);
});

test('permissions: only what the config names, never bypass, queue files protected', async (t) => {
  process.env.TASKQ_TEST_SECRET = 'x';
  process.env.TASKQ_TEST_WANTED = 'x';
  t.after(() => {
    delete process.env.TASKQ_TEST_SECRET;
    delete process.env.TASKQ_TEST_WANTED;
  });
  const { root, queue, run, calls } = workspace(t, { config: { agent: { passEnv: ['TASKQ_TEST_WANTED'] } } });
  mkdirSync(join(root, 'sub'));
  queue.add('a', taskText('cwd: sub\nmodel: opus\n'));
  await run();

  const [work, check] = calls();
  const real = realpathSync(root);
  assert.equal(work.cwd, join(real, 'sub'));
  assert.equal(flag(work.args, '--model'), 'opus');
  assert.equal(flag(work.args, '--permission-mode'), 'dontAsk');
  const allowed = work.args.indexOf('--allowedTools');
  assert.deepEqual(work.args.slice(allowed + 1, allowed + 3), ['Edit(*)', 'Write(*)']);
  assert.deepEqual(work.args.slice(work.args.indexOf('--disallowedTools') + 1), [`Edit(/${real}/taskq.json)`, `Edit(/${real}/tasks/**)`]);
  assert.ok(![...work.args, ...check.args].some((arg) => /skip-permissions|bypass/.test(arg)));
  assert.equal(flag(check.args, '--tools'), 'Read,Glob,Grep');
  assert.ok(check.args.includes('--strict-mcp-config'), 'the reviewer gets no MCP tools');
  assert.ok(work.env.includes('TASKQ_TEST_WANTED'));
  assert.ok(!work.env.includes('TASKQ_TEST_SECRET'));
});

test('queue files stay protected when the folder name contains brackets', async (t) => {
  const { queue, run, calls } = workspace(t, { folder: 'w[b]' });
  queue.add('a', taskText());
  await run();
  const rules = calls()[0].args.filter((arg) => arg.startsWith('Edit(//'));
  assert.equal(rules.length, 2);
  for (const rule of rules) assert.ok(rule.includes('/w\\[b\\]/'), rule);
});

test('a workspace path with a backslash is refused before anything runs', async (t) => {
  const { queue, run, calls } = workspace(t, { folder: 'w\\b' });
  queue.add('a', taskText());
  await assert.rejects(run(), /backslash/);
  assert.equal(calls().length, 0);
});

test('a link that leads out of the workspace is not a valid cwd', async (t) => {
  const { root, queue, run, calls, notices } = workspace(t);
  symlinkSync(tempDir(t), join(root, 'link'));
  queue.add('a', taskText('cwd: link\n'));
  await run();
  assert.equal(queue.find('a').state, 'failed');
  assert.match(notices[0].text, /leads out of the workspace/);
  assert.equal(calls().length, 0);
});

test('question and answer: the task pauses, others continue, the same session resumes', async (t) => {
  const { queue, run, calls, notices } = workspace(t, { work: [{ text: ASK }] });
  queue.add('a', taskText());
  queue.add('b', taskText());
  assert.equal(await run(), 'empty');
  assert.equal(queue.find('b').state, 'review');
  const waiting = queue.find('a');
  assert.equal(waiting.state, 'waiting');
  assert.match(waiting.log[0].text, /^Which format\?\n\n1\. CSV\n2\. JSON\n\nI looked around\.$/);
  assert.deepEqual(notices[0], { event: 'waiting', task: 'a', text: 'Which format? (CSV / JSON)' });

  queue.move(waiting, 'queue', { entries: [entry('answer', 'JSON, please')] });
  await run();
  const [first] = calls();
  const resumed = calls()[3];
  assert.equal(flag(resumed.args, '--resume'), flag(first.args, '--session-id'));
  assert.match(resumed.prompt, /Reply from the human\n\nJSON, please/);
  assert.doesNotMatch(resumed.prompt, /Which format/);
  assert.equal(queue.find('a').state, 'review');
});

test('a quoted question in the middle of a report is not a question', async (t) => {
  const { queue, run } = workspace(t, { work: [{ text: `${ASK}\nThat was my question. All done now.` }] });
  queue.add('a', taskText());
  await run();
  assert.equal(queue.find('a').state, 'review');
});

test('done check: a failing verify command sends the task back with the output', async (t) => {
  const { queue, run, calls } = workspace(t, { work: [{ text: 'All done!' }, { text: 'Now really.', write: 'out.txt' }] });
  queue.add('a', taskText('verify:\n  - cat out.txt\n'));
  await run();

  const task = queue.find('a');
  assert.equal(task.state, 'review');
  assert.deepEqual(kinds(task), ['result', 'check', 'result', 'check']);
  assert.match(task.log[1].text, /`cat out\.txt` exited with code 1[^]*No such file/);
  assert.deepEqual(calls().map(({ call }) => call), ['work', 'work', 'check']);
  assert.match(calls()[1].prompt, /`cat out\.txt` exited with code 1/);
  assert.match(calls()[2].prompt, /written by the agent/);
});

test('done check: still open after the last round, the task waits for a person', async (t) => {
  const { queue, run, calls, notices } = workspace(t, {
    check: [{ text: OPEN }, { text: OPEN }, { text: OPEN }],
    config: { check: { maxRounds: 2 } },
  });
  queue.add('a', taskText());
  await run();
  assert.equal(calls().filter(({ call }) => call === 'work').length, 3);
  assert.equal(queue.find('a').state, 'waiting');
  assert.match(notices[0].text, /still not done after 3 tries\. Open: no tests yet/);
});

test('done check: a reviewer without a clear verdict does not block, but it is said', async (t) => {
  const { queue, run, notices } = workspace(t, { check: [{ text: 'Looks good to me!' }] });
  queue.add('a', taskText());
  await run();
  const task = queue.find('a');
  assert.equal(task.state, 'review');
  assert.match(task.log[1].text, /no clear verdict/);
  assert.match(notices[0].text, /could not decide/);
});

test('usage limit: the run stops, the task keeps its place and resumes later', async (t) => {
  const limit = { error: "You've hit your session limit · resets 3:45pm", exit: 1 };
  const { queue, run, calls, notices } = workspace(t, { work: [limit, limit] });
  queue.add('a', taskText());
  queue.add('b', taskText());
  assert.equal(await run(), 'limit');
  assert.equal(await run(), 'limit');
  assert.equal(calls().length, 2);
  assert.deepEqual(queue.list('queue').map(({ id }) => id), ['a', 'b']);
  assert.equal(queue.find('a').log.length, 1);
  assert.equal(queue.find('a').meta.retries, undefined);
  assert.equal(notices[0].event, 'stopped');

  assert.equal(await run(), 'empty');
  assert.equal(flag(calls()[2].args, '--resume'), flag(calls()[0].args, '--session-id'));
  assert.equal(queue.list('review').length, 2);
});

test('usage limit in watch mode: the run pauses and tries again', async (t) => {
  const controller = new AbortController();
  const { queue, run } = workspace(t, {
    work: [{ error: 'Claude usage limit reached', exit: 1 }],
    config: { watch: { pollSeconds: 0.01, limitPauseMinutes: 0.001 } },
  });
  queue.add('a', taskText());
  const running = run({ watch: true, signal: controller.signal });
  await until(() => queue.list('review').length === 1);
  controller.abort();
  assert.equal(await running, 'interrupted');
});

test('budget: counts resumed sessions once and stops before the next turn', async (t) => {
  const { queue, run, calls } = workspace(t, {
    // The second turn resumes the session, so its total includes the first.
    work: [{ text: 'half', cost: 0.4 }, { text: 'done', cost: 0.7 }],
    check: [{ text: OPEN, cost: 0.1 }, { text: '{"taskq":"verdict","met":true}', cost: 0.1 }],
    config: { budget: { usd: 0.9, hours: 1 } },
  });
  queue.add('a', taskText());
  queue.add('b', taskText());
  assert.equal(await run(), 'limit');
  assert.equal(spentUsd(queue.dir, 1).toFixed(2), '0.90');
  assert.deepEqual(calls().map(({ args }) => flag(args, '--max-budget-usd')), ['0.90', '0.50', '0.40', '0.10']);
  assert.equal(queue.find('a').state, 'review');
  assert.equal(queue.find('b').state, 'queue');
  assert.deepEqual(readEvents(queue.dir).filter(({ event }) => event === 'call').map(({ call }) => call), ['work', 'check', 'work', 'check']);
});

test('setup problem: the run stops and no task is lost to failed/', async (t) => {
  const { queue, run } = workspace(t, { config: { agent: { command: ['taskq-no-such-program'] } } });
  queue.add('a', taskText());
  queue.add('b', taskText());
  assert.equal(await run(), 'setup');
  assert.equal(queue.list('queue').length, 2);
});

test('transient failures are retried, then the task fails', async (t) => {
  const busy = { stderr: 'API Error: Repeated 529 Overloaded errors', exit: 1 };
  const { queue, run, calls } = workspace(t, { work: [busy, { text: 'ok' }, busy, busy, busy] });
  queue.add('a', taskText());
  await run();
  assert.equal(queue.find('a').state, 'review');
  assert.equal(queue.find('a').meta.retries, undefined);
  assert.match(calls()[1].prompt, /Overloaded[^]*cut off/);

  queue.add('b', taskText());
  await run();
  assert.equal(queue.find('b').state, 'failed');
});

test('permanent failures and an agent that gives up go to failed/ at once', async (t) => {
  const { queue, run, notices } = workspace(t, {
    work: [{ stderr: 'something odd', exit: 1 }, { text: 'I tried.\n```json\n{"taskq":"fail","reason":"no database here"}\n```' }],
  });
  queue.add('a', taskText());
  queue.add('b', taskText());
  queue.add('c', taskText('cwd: missing\n'));
  await run();
  assert.deepEqual(queue.list('failed').map(({ id }) => id), ['a', 'b', 'c']);
  assert.match(notices[0].text, /something odd/);
  assert.match(notices[1].text, /no database here/);
  assert.match(notices[2].text, /"missing" does not exist/);
});

test('a broken task file goes to failed/ unchanged and does not stop the queue', async (t) => {
  const { queue, run, notices } = workspace(t);
  const text = '---\ntitle: No criteria\n---\n';
  writeFileSync(join(queue.dir, 'queue', 'Broken one.md'), text);
  queue.add('b', taskText());
  assert.equal(await run(), 'empty');
  assert.equal(readFileSync(join(queue.dir, 'failed', 'Broken one.md'), 'utf8'), text);
  assert.match(notices[0].text, /"acceptance" is missing/);
  assert.equal(queue.find('b').state, 'review');
});

test('stopping the runner ends the agent and puts the task back', async (t) => {
  const controller = new AbortController();
  const { queue, run, calls } = workspace(t, { work: [{ hang: true }] });
  queue.add('a', taskText());
  const running = run({ signal: controller.signal });
  await until(() => calls().length === 1);
  controller.abort();
  assert.equal(await running, 'interrupted');
  assert.equal(queue.find('a').state, 'queue');
  assert.equal(existsSync(join(queue.dir, '.lock')), false);
});

test('an agent that hangs is stopped after the timeout', async (t) => {
  const { queue, run } = workspace(t, {
    work: [{ hang: true }],
    config: { agent: { timeoutMinutes: 0.005 }, retry: { max: 0 } },
  });
  queue.add('a', taskText());
  await run();
  assert.match(queue.find('a').log[0].text, /timed out/);
});

test('a lost session is replaced by a new one that gets the whole story', async (t) => {
  const { queue, run, calls } = workspace(t, {
    work: [{ text: ASK }, { stderr: 'No conversation found with session ID: x', exit: 1 }, { text: 'ok' }],
  });
  queue.add('a', taskText());
  await run();
  queue.move(queue.find('a'), 'queue', { entries: [entry('answer', 'JSON')] });
  await run();
  const last = calls()[2];
  assert.notEqual(flag(last.args, '--session-id'), flag(calls()[0].args, '--session-id'));
  assert.match(last.prompt, /Do the thing[^]*Which format[^]*JSON/);
  assert.equal(queue.find('a').state, 'review');
});
