import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.js';
import { Queue } from '../src/queue.js';
import { runQueue } from '../src/runner.js';

export const CLI = fileURLToPath(new URL('../bin/taskq.js', import.meta.url));
const FAKE_AGENT = fileURLToPath(new URL('./fake-agent.js', import.meta.url));

/** @param {string} [extra] more frontmatter lines */
export const taskText = (extra = '') => `---
title: A task
acceptance:
  - it works
${extra}---

Do the thing.
`;

/** @param {import('node:test').TestContext} t */
export function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'taskq-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * A workspace whose agent plays back the given turns.
 * @param {import('node:test').TestContext} t
 * @param {{ work?: object[], check?: object[], config?: any, folder?: string }} [options]
 */
export function workspace(t, { work = [], check = [], config = {}, folder = '.' } = {}) {
  const root = join(tempDir(t), folder);
  mkdirSync(root, { recursive: true });
  const script = join(root, 'script.json');
  const calls = join(root, 'calls.jsonl');
  writeFileSync(script, JSON.stringify({ work, check }));
  writeFileSync(join(root, 'taskq.json'), JSON.stringify({
    retry: { max: 2, delaySeconds: 0 },
    ...config,
    agent: { command: [process.execPath, FAKE_AGENT, script], ...config.agent },
  }));
  const queue = new Queue(join(root, 'tasks'));
  queue.create();

  /** @type {import('../src/notify.js').Notice[]} */
  const notices = [];
  return {
    root,
    queue,
    notices,
    /** @returns {{ call: string, args: string[], prompt: string, cwd: string, env: string[] }[]} */
    calls: () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []),
    /** @param {Partial<import('../src/runner.js').RunnerOptions>} [options] */
    run: (options) => runQueue({
      root,
      queue,
      config: loadConfig(root),
      notify: async (notice) => void notices.push(notice),
      report: () => {},
      ...options,
    }),
  };
}

/** The value after a flag. @param {string[]} args @param {string} flag */
export const flag = (args, flag) => args[args.indexOf(flag) + 1];

/** @param {() => boolean} condition */
export async function until(condition) {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('timed out waiting for a condition');
}
