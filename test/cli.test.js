import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEFAULTS } from '../src/config.js';
import { demoOutput, IMAGE_FILE, renderSvg } from '../scripts/render-demo.js';
import { CLI, flag, taskText, tempDir, until, workspace } from './helpers.js';

/** @param {string} cwd @param {string[]} args */
function taskq(cwd, ...args) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });
  return { status, stdout, stderr };
}

test('the demo runs, and the image in the README shows its real output', () => {
  const isCurrent = renderSvg(demoOutput()) === readFileSync(IMAGE_FILE, 'utf8');
  assert.ok(isCurrent, 'docs/images/demo.svg is out of date: run "npm run demo:image"');
});

test('init, add, status, approve', (t) => {
  const dir = tempDir(t);
  assert.match(taskq(dir, 'status').stderr, /run "taskq init"/);
  assert.equal(taskq(dir, 'init').status, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'taskq.json'), 'utf8')), DEFAULTS);
  assert.equal(taskq(dir, 'init').status, 1);

  assert.equal(taskq(dir, 'add', '--title', 'Fix: the parser', '--accept', 'tests pass', '--verify', 'npm test').status, 0);
  assert.match(taskq(dir, 'add', '--title', 'No criteria').stderr, /"acceptance" is missing/);
  assert.match(taskq(dir, 'add', 'missing.md').stderr, /does not exist/);

  mkdirSync(join(dir, 'sub'));
  assert.match(taskq(join(dir, 'sub'), 'status').stdout, /queue\s+1\n\s+fix-the-parser\s+Fix: the parser/);
  assert.match(taskq(dir, 'approve', 'fix-the-parser').stderr, /only tasks in review/);
  assert.match(taskq(dir, 'answer', 'fix-the-parser', 'x').stderr, /only tasks in waiting, review or failed/);
  assert.match(taskq(dir, 'run', '--wrong').stderr, /^taskq: Unknown option/);
});

test('a wrong setting is an error, not a surprise', (t) => {
  const { root } = workspace(t);
  for (const [config, message] of /** @type {[object, RegExp][]} */ ([
    [{ agent: { allowedTool: [] } }, /unknown setting "agent\.allowedTool"/],
    [{ agent: { allowedTools: 'Bash' } }, /"agent\.allowedTools" must be of type list/],
    [{ agent: { permissionMode: 'yolo' } }, /must be one of/],
  ])) {
    writeFileSync(join(root, 'taskq.json'), JSON.stringify(config));
    const { status, stderr } = taskq(root, 'run');
    assert.equal(status, 1);
    assert.match(stderr, message);
  }
});

test('the runner is killed mid-turn: the task stays visible and resumes in the same session', async (t) => {
  const { root, queue, calls } = workspace(t, { work: [{ hang: true }] });
  queue.add('a', taskText());
  const runner = spawn(process.execPath, [CLI, 'run'], { cwd: root, stdio: 'ignore' });
  await until(() => calls().length === 1);
  assert.match(taskq(root, 'run').stderr, /another runner is active/);

  runner.kill('SIGKILL');
  await once(runner, 'exit');
  assert.equal(queue.find('a').state, 'running');
  assert.match(taskq(root, 'status').stdout, /running\s+1 \(interrupted/);

  // The agent outlived the runner. Nothing starts until it is gone.
  assert.match(taskq(root, 'run').stderr, /child process \d+ is still active/);
  const { child } = JSON.parse(readFileSync(join(queue.dir, '.lock'), 'utf8'));
  process.kill(child, 'SIGKILL');
  await until(() => !isAlive(child));

  const { status, stdout } = taskq(root, 'run');
  assert.equal(status, 0);
  assert.match(stdout, /recovered[^]*resume[^]*review/);
  assert.equal(flag(calls()[1].args, '--resume'), flag(calls()[0].args, '--session-id'));
  assert.match(calls()[1].prompt, /runner stopped while this task was running/);
  assert.equal(existsSync(join(queue.dir, '.lock')), false);
});

/** @param {number} pid */
function isAlive(pid) {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}
