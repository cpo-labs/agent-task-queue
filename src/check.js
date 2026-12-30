// The done check: is the task really finished? First the verify commands from
// the task file, then a second agent call that can only read.

import { callAgent, MIN_BUDGET_USD } from './agent.js';
import { pickEnv, run } from './process.js';
import { checkPrompt, splitSignal } from './prompt.js';

/** @typedef {import('./task.js').Task} Task */
/**
 * @typedef {object} CheckResult
 * @property {'met' | 'open' | 'unknown' | 'aborted'} verdict
 * @property {string} text what the human and the agent get to read
 * @property {number | null} [usd] set if the reviewer was called
 */
/**
 * @param {object} options
 * @param {import('./config.js').Config} options.config
 * @param {Task} options.task
 * @param {string} options.report
 * @param {string} options.cwd
 * @param {number} options.maxUsd
 * @param {AbortSignal} [options.signal]
 * @param {(pid: number | undefined) => void} [options.onChild]
 * @param {(command: string, ok: boolean) => void} [options.onVerify]
 * @returns {Promise<CheckResult>}
 */
export async function doneCheck({ config, task, report, cwd, maxUsd, signal, onChild, onVerify }) {
  /** @type {string[]} */
  const passed = [];
  for (const command of task.meta.verify ?? []) {
    const result = await run({
      command,
      cwd,
      env: pickEnv(config.agent.passEnv),
      timeoutMs: config.agent.timeoutMinutes * 60_000,
      signal,
      onChild,
    });
    if (result.failure === 'aborted') return { verdict: 'aborted', text: '' };
    const ok = result.code === 0 && !result.failure;
    onVerify?.(command, ok);
    const output = `${result.output}\n${result.stderr}`.trim().slice(-2_000);
    if (!ok) {
      const reason = result.failure === 'timeout' ? 'timed out' : `exited with code ${result.code}`;
      return { verdict: 'open', text: `Open: \`${command}\` ${reason}.${output && `\n\n${output}`}` };
    }
    passed.push(`\`${command}\` passed.${output && `\n${output}`}`);
  }

  const verified = passed.join('\n\n');
  if (!config.check.reviewer) return { verdict: 'met', text: verified || 'No verify commands, and the reviewer is off.' };
  if (maxUsd < MIN_BUDGET_USD) return { verdict: 'unknown', text: 'The reviewer did not run: the budget is used up.' };

  const review = await callAgent({
    agent: config.agent,
    model: config.check.model,
    cwd,
    prompt: checkPrompt(task, report, verified),
    maxUsd,
    signal,
    onChild,
  });
  const usd = review.totalUsd;
  if (review.failure === 'aborted') return { verdict: 'aborted', text: '', usd };
  if (!review.ok) return { verdict: 'unknown', text: `The reviewer did not run: ${review.text}`, usd };

  const { signal: verdict, before } = splitSignal(review.text);
  const open = Array.isArray(verdict?.open) ? verdict.open.map(String) : [];
  if (verdict?.taskq !== 'verdict' || typeof verdict.met !== 'boolean') {
    return { verdict: 'unknown', text: `The reviewer gave no clear verdict:\n\n${review.text}`, usd };
  }
  if (verdict.met && !open.length) return { verdict: 'met', text: `All criteria met.\n\n${before}`, usd };
  const points = open.length ? open.map((/** @type {string} */ point) => `- ${point}`).join('\n') : before;
  return { verdict: 'open', text: `Open: ${open[0] ?? 'see below'}\n\n${points}`, usd };
}
