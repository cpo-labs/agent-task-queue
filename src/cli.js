// The command line. Each command is a thin layer over Queue and runQueue.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { CONFIG_FILE, DEFAULTS, findWorkspace, loadConfig } from './config.js';
import { runDemo } from './demo.js';
import { spentUsd } from './events.js';
import { isRunnerActive } from './lock.js';
import { notifyAll, webhookNotifier } from './notify.js';
import { bold, colored, dim, print, printRow } from './output.js';
import { isBroken, Queue, STATES } from './queue.js';
import { runQueue } from './runner.js';
import { entry, formatTask, TaskError } from './task.js';

const HELP = `taskq: a queue of Markdown task files for Claude Code

  taskq init [--stub]              set up a workspace in this folder
  taskq add <file.md>...           add task files to the queue
  taskq add --title <text> --accept <text>... [--verify <command>]... [--body <text>]
                                   write a task and add it
  taskq run [--watch]              work through the queue
  taskq status                     what is where, and what needs you
  taskq answer <task> <text>       answer a question, or send a task in review or failed back
  taskq approve <task>...          accept reviewed work
  taskq demo                       play a complete run with a stub, no account needed

--stub uses a scripted stand-in for Claude that knows the tasks in examples/.
Exit codes of "run": 0 queue empty, 1 error, 2 stopped at a limit, 130 interrupted.
`;

const EXIT_CODES = { empty: 0, setup: 1, limit: 2, interrupted: 130 };

/** @param {string[]} argv @returns {Promise<number>} the exit code */
export async function main(argv) {
  try {
    return await dispatch(argv);
  } catch (error) {
    const usage = String(/** @type {NodeJS.ErrnoException} */ (error).code).startsWith('ERR_PARSE_ARGS');
    if (!(error instanceof TaskError) && !usage) throw error;
    console.error(`taskq: ${/** @type {Error} */ (error).message}`);
    return 1;
  }
}

/** @param {string[]} argv */
async function dispatch([command, ...args]) {
  switch (command) {
    case 'init': return init(args);
    case 'add': return add(args);
    case 'run': return runCommand(args);
    case 'status': return status(args);
    case 'answer': return answer(args);
    case 'approve': return approve(args);
    case 'demo': return runDemo(args);
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      print(HELP.trimEnd());
      return 0;
    default:
      throw new TaskError(`unknown command "${command}" (see "taskq help")`);
  }
}

/** @param {string} [root] */
function open(root = findWorkspace(process.cwd())) {
  return { root, queue: new Queue(join(root, 'tasks')) };
}

/** @param {string[]} args */
function init(args) {
  const { values } = parseArgs({ args, options: { stub: { type: 'boolean' } } });
  const { root, queue } = open(process.cwd());
  const file = join(root, CONFIG_FILE);
  if (existsSync(file)) throw new TaskError(`${CONFIG_FILE} already exists here`);

  const stub = fileURLToPath(new URL('../stub/claude-stub.js', import.meta.url));
  const command = values.stub ? [process.execPath, stub] : DEFAULTS.agent.command;
  mkdirSync(queue.dir, { recursive: true });
  queue.create();
  writeFileSync(join(queue.dir, '.gitignore'), '.lock\n.*.tmp\nevents.jsonl\n');
  writeFileSync(file, `${JSON.stringify({ ...DEFAULTS, agent: { ...DEFAULTS.agent, command } }, null, 2)}\n`);
  print(`Created ${CONFIG_FILE} and tasks/${values.stub ? ' (using the stub, not Claude)' : ''}`);
  return 0;
}

/** @param {string[]} args */
function add(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      title: { type: 'string' },
      accept: { type: 'string', multiple: true },
      verify: { type: 'string', multiple: true },
      body: { type: 'string' },
    },
  });
  const { queue } = open();
  if (values.title !== undefined) {
    if (positionals.length) throw new TaskError('use either files or --title, not both');
    const meta = { title: values.title, acceptance: values.accept ?? [], verify: values.verify };
    const text = formatTask({ id: '', state: 'queue', meta, description: values.body ?? '', log: [] });
    addOne(queue, values.title, text);
    return 0;
  }
  if (values.accept || values.verify || values.body !== undefined) throw new TaskError('--accept, --verify and --body need --title');
  if (!positionals.length) throw new TaskError('nothing to add: name a file or use --title');
  for (const file of positionals) {
    if (!existsSync(file)) throw new TaskError(`${file} does not exist`);
    try {
      addOne(queue, basename(file, '.md'), readFileSync(file, 'utf8'));
    } catch (error) {
      if (error instanceof TaskError) throw new TaskError(`${file}: ${error.message}`);
      throw error;
    }
  }
  return 0;
}

/** @param {Queue} queue @param {string} name @param {string} text */
function addOne(queue, name, text) {
  const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  if (!id) throw new TaskError(`cannot make a file name from "${name}"`);
  queue.add(id, text);
  print(`Added tasks/queue/${id}.md`);
}

/** @param {string[]} args */
async function runCommand(args) {
  const { values } = parseArgs({ args, options: { watch: { type: 'boolean' } } });
  const { root, queue } = open();
  const config = loadConfig(root);
  /** @param {string} message */
  const warn = (message) => console.error(`taskq: ${message}`);
  if (config.agent.permissionMode === 'bypassPermissions') warn('permission checks are off (agent.permissionMode)');

  const notifiers = [(/** @type {import('./notify.js').Notice} */ { task, event, text }) => printRow(task ?? '-', event, text)];
  const url = process.env.TASKQ_WEBHOOK_URL;
  const notify = notifyAll(url ? [...notifiers, webhookNotifier(url)] : notifiers, warn);

  const controller = new AbortController();
  const stop = () => {
    if (controller.signal.aborted) process.exit(EXIT_CODES.interrupted);
    warn('stopping, the task goes back to the queue');
    controller.abort();
  };
  process.on('SIGINT', stop).on('SIGTERM', stop);
  try {
    const reason = await runQueue({ root, config, queue, notify, report: printRow, watch: values.watch, signal: controller.signal });
    return EXIT_CODES[reason];
  } finally {
    process.off('SIGINT', stop).off('SIGTERM', stop);
  }
}

/** @param {string[]} args */
function status(args) {
  parseArgs({ args });
  const { root, queue } = open();
  const { budget } = loadConfig(root);
  for (const state of STATES) {
    const items = queue.list(state);
    const width = Math.max(14, ...items.map(({ id }) => id.length));
    const note = state === 'running' && items.length && !isRunnerActive(queue.dir) ? ' (interrupted, "taskq run" resumes it)' : '';
    print(`${colored(bold(state.padEnd(8)), state)} ${items.length}${note}`);
    for (const item of items) {
      if (isBroken(item)) {
        print(`  ${item.id.padEnd(width)} cannot be read: ${item.problem}`);
        continue;
      }
      print(`  ${item.id.padEnd(width)} ${item.meta.title}`);
      const last = item.log.at(-1);
      if (last && ['waiting', 'failed', 'review'].includes(state)) print(dim(`  ${''.padEnd(width)} ${last.kind}: ${last.text.split('\n')[0]}`));
    }
  }
  print(dim(`spent $${spentUsd(queue.dir, budget.hours).toFixed(2)} of $${budget.usd.toFixed(2)} in the last ${budget.hours} h`));
  return 0;
}

/** @param {string[]} args */
function answer(args) {
  const { positionals: [id, ...words] } = parseArgs({ args, allowPositionals: true });
  const text = words.join(' ').trim();
  if (!id || !text) throw new TaskError('usage: taskq answer <task> <text>');
  const { queue } = open();
  const task = queue.find(id);
  if (!['waiting', 'review', 'failed'].includes(task.state)) {
    throw new TaskError(`"${id}" is in ${task.state}/: only tasks in waiting, review or failed take an answer`);
  }
  queue.move(task, 'queue', { entries: [entry('answer', text)] });
  print(`${id} is back in the queue with your answer`);
  return 0;
}

/** @param {string[]} args */
function approve(args) {
  const { positionals } = parseArgs({ args, allowPositionals: true });
  if (!positionals.length) throw new TaskError('usage: taskq approve <task>...');
  const { queue } = open();
  for (const id of positionals) {
    const task = queue.find(id);
    if (task.state !== 'review') throw new TaskError(`"${id}" is in ${task.state}/: only tasks in review can be approved`);
    queue.move(task, 'done');
    print(`${id} is done`);
  }
  return 0;
}
