// `taskq demo`: runs the real commands in a new folder, with the stub in place of Claude.

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { bold, dim, print } from './output.js';
import { TaskError } from './task.js';

const FOLDER = 'taskq-demo';

const STEPS = [
  ['init', '--stub'],
  ['add', 'examples/editorconfig.md', 'examples/date-format.md', 'examples/contributing.md'],
  ['run'],
  ['answer', 'date-format', 'ISO 8601, always in UTC'],
  ['run'],
  ['approve', 'editorconfig', 'contributing', 'date-format'],
  ['status'],
];

/** @param {string[]} args */
export function runDemo(args) {
  parseArgs({ args });
  const dir = resolve(FOLDER);
  if (existsSync(dir)) throw new TaskError(`${FOLDER}/ already exists: delete it to run the demo again`);
  mkdirSync(dir);
  cpSync(fileURLToPath(new URL('../examples', import.meta.url)), `${dir}/examples`, { recursive: true });

  const cli = fileURLToPath(new URL('../bin/taskq.js', import.meta.url));
  for (const step of STEPS) {
    print(bold(`$ taskq ${step.map((arg) => (arg.includes(' ') ? `"${arg}"` : arg)).join(' ')}`));
    const { status } = spawnSync(process.execPath, [cli, ...step], { cwd: dir, stdio: 'inherit' });
    if (status !== 0) return status ?? 1;
    print('');
  }
  print(dim(`Everything is in ${FOLDER}/. Start with ${FOLDER}/tasks/done/date-format.md`));
  return 0;
}
