// One runner per workspace. Two would treat each other's running task as a leftover.

import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TaskError } from './task.js';

/** @param {string} dir */
const fileIn = (dir) => join(dir, '.lock');

/** @param {string} dir */
export function acquireLock(dir) {
  const file = fileIn(dir);
  for (;;) {
    try {
      writeFileSync(file, JSON.stringify({ pid: process.pid }), { flag: 'wx' });
      break;
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error;
    }
    const { pid, child } = readLock(dir);
    if (isAlive(pid)) throw new TaskError(`another runner is active (pid ${pid}). If that is wrong, delete ${file}`);
    // The runner died but its agent may still be editing files. Starting a
    // second one on the same session would have both at work at once.
    if (isAlive(child)) {
      throw new TaskError(`the last runner is gone but its child process ${child} is still active. Wait for it or stop it. If that is wrong, delete ${file}`);
    }
    unlinkSync(file);
  }
  return {
    /** @param {number | undefined} child pid of the process the runner is waiting for */
    setChild: (child) => writeFileSync(file, JSON.stringify({ pid: process.pid, child })),
    release: () => unlinkSync(file),
  };
}

/** @param {string} dir */
export const isRunnerActive = (dir) => isAlive(readLock(dir).pid);

/** @param {string} dir @returns {{ pid?: number, child?: number }} */
function readLock(dir) {
  try {
    return JSON.parse(readFileSync(fileIn(dir), 'utf8'));
  } catch {
    return {};
  }
}

/** @param {number | undefined} pid */
function isAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code === 'EPERM';
  }
}
