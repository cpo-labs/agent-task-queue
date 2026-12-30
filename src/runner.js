// The loop: take the next task, run one agent turn, decide where the task goes.

import { randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { callAgent, MIN_BUDGET_USD } from './agent.js';
import { doneCheck } from './check.js';
import { CONFIG_FILE } from './config.js';
import { appendEvent, spentUsd } from './events.js';
import { acquireLock } from './lock.js';
import { instructions, resumePrompt, splitSignal, workPrompt } from './prompt.js';
import { isBroken } from './queue.js';
import { entry } from './task.js';

/** @typedef {import('./task.js').Task} Task */
/** @typedef {import('./agent.js').AgentResult} AgentResult */
/** @typedef {'empty' | 'limit' | 'setup' | 'interrupted'} StopReason */
/** What the loop should do after a turn. @typedef {{ stop?: StopReason, text?: string, waitMs?: number }} Next */
/**
 * @typedef {object} RunnerOptions
 * @property {string} root the workspace: the folder with taskq.json
 * @property {import('./config.js').Config} config
 * @property {import('./queue.js').Queue} queue
 * @property {(notice: import('./notify.js').Notice) => Promise<void>} notify for what needs a person
 * @property {(task: string, word: string, text: string) => void} report for progress
 * @property {boolean} [watch] keep going when the queue is empty or a limit is reached
 * @property {AbortSignal} [signal]
 */

/** @param {RunnerOptions} options @returns {Promise<StopReason>} */
export async function runQueue(options) {
  if (options.root.includes('\\')) {
    throw new Error('The workspace path contains a backslash. Its permission rules would not work, so rename the folder.');
  }
  const lock = acquireLock(options.queue.dir);
  try {
    return await new Runner(options, lock.setChild).loop();
  } finally {
    lock.release();
  }
}

class Runner {
  /**
   * @param {RunnerOptions} options
   * @param {(pid: number | undefined) => void} onChild
   */
  constructor(options, onChild) {
    this.options = options;
    this.queue = options.queue;
    this.config = options.config;
    this.root = realpathSync(options.root);
    this.onChild = onChild;
  }

  /** @returns {Promise<StopReason>} */
  async loop() {
    const { watch, signal, notify } = this.options;
    await this.recover();
    let paused = false;
    while (!signal?.aborted) {
      const next = await this.step();
      if (next.stop === 'interrupted') break;
      if (next.stop === 'setup' || (next.stop && !watch)) {
        if (next.stop !== 'empty') await notify({ event: 'stopped', text: next.text ?? next.stop });
        return next.stop;
      }
      if (next.stop === 'limit') {
        const { limitPauseMinutes } = this.config.watch;
        if (!paused) await notify({ event: 'stopped', text: `${next.text}. Trying again every ${limitPauseMinutes} minutes` });
        paused = true;
        await this.wait(limitPauseMinutes * 60_000);
      } else {
        if (!next.stop) paused = false;
        await this.wait(next.stop === 'empty' ? this.config.watch.pollSeconds * 1_000 : next.waitMs);
      }
    }
    return 'interrupted';
  }

  /** Tasks in running/ at startup belong to a runner that died. They go back and resume. */
  async recover() {
    for (const task of this.queue.list('running')) {
      if (isBroken(task)) {
        await this.rejectFile(task);
        continue;
      }
      this.queue.move(task, 'queue', { entries: [entry('error', 'The runner stopped while this task was running.')] });
      this.options.report(task.id, 'recovered', 'was left in running/, back in the queue');
    }
  }

  /** @returns {Promise<Next>} */
  async step() {
    const [task] = this.queue.list('queue');
    if (!task) return { stop: 'empty' };
    if (isBroken(task)) {
      await this.rejectFile(task);
      return {};
    }
    if (this.budgetLeft() < MIN_BUDGET_USD) {
      const { usd, hours } = this.config.budget;
      return { stop: 'limit', text: `Budget of $${usd} in ${hours} h is used up` };
    }
    return this.turn(task);
  }

  /** @param {Task} queued @returns {Promise<Next>} */
  async turn(queued) {
    const cwd = join(this.root, queued.meta.cwd ?? '.');
    if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
      return this.fail(queued, `The folder "${queued.meta.cwd}" does not exist.`);
    }
    const root = realpathSync(this.root);
    if (!`${realpathSync(cwd)}${sep}`.startsWith(`${root}${sep}`)) {
      return this.fail(queued, `The folder "${queued.meta.cwd}" leads out of the workspace.`);
    }

    // The session id is on disk before the agent starts, so a crash at any
    // point leaves enough behind to resume.
    const resume = queued.meta.session !== undefined;
    let task = this.queue.move(queued, 'running', { patch: { session: queued.meta.session ?? randomUUID() } });
    this.options.report(task.id, resume ? 'resume' : 'start', task.meta.title);

    let result = await this.work(task, cwd, resume);
    if (result.failure === 'session-lost') {
      this.options.report(task.id, 'restart', 'the old session is gone, starting a new one');
      task = this.queue.save(task, { patch: { session: randomUUID(), session_cost: undefined } });
      result = await this.work(task, cwd, false);
    }
    task = this.recordCost(task, result);
    if (!result.ok) return this.afterFailure(task, result);

    const { signal, before } = splitSignal(result.text);
    if (signal?.taskq === 'ask') return this.ask(task, signal, before);
    if (signal?.taskq === 'fail') return this.fail(task, `The agent gave up: ${signal.reason ?? 'no reason given'}`, before);
    return this.check(task, result, cwd);
  }

  /** @param {Task} task @param {string} cwd @param {boolean} resume */
  work(task, cwd, resume) {
    return callAgent({
      agent: this.config.agent,
      model: task.meta.model ?? this.config.agent.model,
      cwd,
      prompt: resume ? resumePrompt(task) : workPrompt(task),
      maxUsd: this.budgetLeft(),
      session: {
        id: /** @type {string} */ (task.meta.session),
        resume,
        instructions: instructions(task),
        protect: [join(this.root, CONFIG_FILE), join(realpathSync(this.queue.dir), '**')],
      },
      signal: this.options.signal,
      onChild: this.onChild,
      onTool: (tool, target) => {
        const path = target.startsWith(`${cwd}/`) ? relative(cwd, target) : target;
        this.options.report(task.id, 'tool', `${tool} ${path}`.trim().slice(0, 100));
      },
    });
  }

  /** @param {Task} task @param {AgentResult} result @param {string} cwd @returns {Promise<Next>} */
  async check(task, result, cwd) {
    const report = [result.text || '(no report)', result.denied.length && `Denied by the permissions: ${result.denied.join('; ')}`]
      .filter(Boolean).join('\n\n');
    const check = await doneCheck({
      config: this.config,
      task,
      report,
      cwd,
      maxUsd: this.budgetLeft(),
      signal: this.options.signal,
      onChild: this.onChild,
      onVerify: (command, ok) => this.options.report(task.id, 'verify', `${ok ? 'ok    ' : 'failed'}  ${command}`),
    });
    if (check.usd !== undefined) this.logCall(task.id, 'check', check.usd, check.verdict);

    const entries = [entry('result', report)];
    if (check.verdict === 'aborted') return this.interrupted(task, entries);
    entries.push(entry('check', check.text));
    this.options.report(task.id, 'check', firstLine(check.text));

    if (check.verdict !== 'open') {
      this.queue.move(task, 'review', { entries, patch: { retries: undefined, rounds: undefined } });
      const text = check.verdict === 'met' ? 'ready for your review' : 'ready for your review, but the done check could not decide';
      await this.options.notify({ event: 'review', task: task.id, text });
      return {};
    }
    const rounds = (task.meta.rounds ?? 0) + 1;
    if (rounds > this.config.check.maxRounds) {
      this.queue.move(task, 'waiting', { entries, patch: { retries: undefined, rounds: undefined } });
      await this.options.notify({ event: 'waiting', task: task.id, text: `still not done after ${rounds} tries. ${firstLine(check.text)}` });
      return {};
    }
    this.queue.move(task, 'queue', { entries, patch: { retries: undefined, rounds } });
    return {};
  }

  /** @param {Task} task @param {any} signal @param {string} context @returns {Promise<Next>} */
  async ask(task, signal, context) {
    const question = String(signal.question ?? '').trim() || 'The agent has a question but did not say which.';
    /** @type {string[]} */
    const options = Array.isArray(signal.options) ? signal.options.map(String) : [];
    const text = [question, options.map((option, i) => `${i + 1}. ${option}`).join('\n'), context].filter(Boolean).join('\n\n');
    this.queue.move(task, 'waiting', { entries: [entry('question', text)], patch: { retries: undefined } });
    await this.options.notify({
      event: 'waiting',
      task: task.id,
      text: options.length ? `${question} (${options.join(' / ')})` : question,
    });
    return {};
  }

  /** @param {Task} task @param {AgentResult} result @returns {Promise<Next>} */
  async afterFailure(task, { failure, text }) {
    if (failure === 'aborted') return this.interrupted(task);
    if (failure === 'setup' || failure === 'limit') {
      // Waiting for a limit can take many attempts. One entry for them is enough.
      const known = task.log.at(-1)?.text === text;
      this.queue.move(task, 'queue', { entries: known ? [] : [entry('error', text)] });
      return { stop: failure, text: firstLine(text) };
    }
    const retries = (task.meta.retries ?? 0) + 1;
    if (failure !== 'transient' || retries > this.config.retry.max) return this.fail(task, text);

    const waitMs = this.config.retry.delaySeconds * 1_000 * 2 ** (retries - 1);
    this.queue.move(task, 'queue', { entries: [entry('error', text)], patch: { retries } });
    this.options.report(task.id, 'retry', `${retries} of ${this.config.retry.max} in ${waitMs / 1_000} s: ${firstLine(text)}`);
    return { waitMs };
  }

  /** @param {Task} task @param {string} reason @param {string} [context] @returns {Promise<Next>} */
  async fail(task, reason, context = '') {
    const text = [reason, context].filter(Boolean).join('\n\n');
    this.queue.move(task, 'failed', { entries: [entry('error', text)], patch: { retries: undefined, rounds: undefined } });
    await this.options.notify({ event: 'failed', task: task.id, text: firstLine(reason) });
    return {};
  }

  /** @param {Task} task @param {import('./task.js').Entry[]} [entries] @returns {Next} */
  interrupted(task, entries = []) {
    this.queue.move(task, 'queue', { entries: [...entries, entry('error', 'The runner was stopped during this turn.')] });
    this.options.report(task.id, 'interrupted', 'back in the queue');
    return { stop: 'interrupted' };
  }

  /** @param {import('./queue.js').BrokenTask} item */
  async rejectFile(item) {
    this.queue.reject(item);
    await this.options.notify({ event: 'failed', task: item.id, text: `cannot read the task file: ${item.problem}` });
  }

  /**
   * Claude Code reports the running total of a session, so a resumed turn costs
   * the difference to the last total.
   * @param {Task} task @param {AgentResult} result
   */
  recordCost(task, { totalUsd, ok, failure }) {
    const before = task.meta.session_cost ?? 0;
    const usd = totalUsd !== null && totalUsd >= before ? totalUsd - before : totalUsd;
    this.logCall(task.id, 'work', usd, ok ? 'ok' : String(failure));
    return totalUsd === null ? task : this.queue.save(task, { patch: { session_cost: totalUsd } });
  }

  /** @param {string} task @param {'work' | 'check'} call @param {number | null} usd @param {string} outcome */
  logCall(task, call, usd, outcome) {
    appendEvent(this.queue.dir, { event: 'call', task, call, outcome, cost_usd: usd });
  }

  budgetLeft() {
    const { usd, hours } = this.config.budget;
    return Math.max(0, usd - spentUsd(this.queue.dir, hours));
  }

  /** @param {number} [ms] */
  async wait(ms) {
    if (!ms) return;
    try {
      await sleep(ms, undefined, { signal: this.options.signal });
    } catch {
      // interrupted: the loop ends by itself
    }
  }
}

/** @param {string} text */
const firstLine = (text) => text.split('\n')[0];
