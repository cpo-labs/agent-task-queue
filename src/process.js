// Runs one child process with a timeout, a way to cancel it, and a small environment.

import { spawn } from 'node:child_process';

const KEEP_CHARS = 8_000;
const KILL_AFTER_MS = 5_000;

const BASE_ENV = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TERM', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TMPDIR', 'TZ'];

/**
 * Only the named variables reach the child, so a token in your shell stays there.
 * @param {string[]} extra
 */
export function pickEnv(extra) {
  return Object.fromEntries([...BASE_ENV, ...extra].flatMap((name) => {
    const value = process.env[name];
    return value === undefined ? [] : [[name, value]];
  }));
}

/**
 * @typedef {object} RunOptions
 * @property {string} command
 * @property {string[]} [args] without args the command is run by the shell
 * @property {string} cwd
 * @property {Record<string, string>} env
 * @property {string} [input]
 * @property {number} timeoutMs
 * @property {AbortSignal} [signal]
 * @property {(line: string) => void} [onLine] called for each line of stdout
 * @property {(pid: number | undefined) => void} [onChild] called with the pid, then with undefined at the end
 */
/** @typedef {{ code: number | null, output: string, stderr: string, failure: '' | 'timeout' | 'aborted' | 'spawn' }} RunResult */

/** Never rejects. @param {RunOptions} options @returns {Promise<RunResult>} */
export function run({ command, args, cwd, env, input = '', timeoutMs, signal, onLine, onChild }) {
  return new Promise((resolve) => {
    // A process group of its own, so that cancelling reaches grandchildren too.
    const child = spawn(command, args ?? [], { cwd, env, shell: !args, detached: true });
    /** @type {RunResult} */
    const result = { code: null, output: '', stderr: '', failure: '' };
    let rest = '';
    /** @type {NodeJS.Timeout | undefined} */
    let killTimer;

    /** @param {NodeJS.Signals} name */
    const kill = (name) => {
      try {
        if (child.pid) process.kill(-child.pid, name);
      } catch {
        // already gone
      }
    };
    /** @param {'timeout' | 'aborted'} failure */
    const stop = (failure) => {
      if (result.failure) return;
      result.failure = failure;
      kill('SIGTERM');
      killTimer = setTimeout(() => kill('SIGKILL'), KILL_AFTER_MS);
    };
    const onAbort = () => stop('aborted');
    const timer = setTimeout(() => stop('timeout'), timeoutMs);
    const finish = () => {
      clearTimeout(timer);
      clearTimeout(killTimer);
      signal?.removeEventListener('abort', onAbort);
      if (rest) onLine?.(rest);
      onChild?.(undefined);
      resolve(result);
    };

    child.stdout.setEncoding('utf8').on('data', (/** @type {string} */ chunk) => {
      result.output = (result.output + chunk).slice(-KEEP_CHARS);
      if (!onLine) return;
      const lines = (rest + chunk).split('\n');
      rest = lines.pop() ?? '';
      lines.forEach(onLine);
    });
    child.stderr.setEncoding('utf8').on('data', (/** @type {string} */ chunk) => {
      result.stderr = (result.stderr + chunk).slice(-KEEP_CHARS);
    });
    child.on('error', (error) => {
      if (child.pid) return;
      result.failure = 'spawn';
      result.stderr = error.message;
      finish();
    });
    child.on('close', (code) => {
      if (result.failure === 'spawn') return;
      result.code = code;
      finish();
    });
    child.stdin.on('error', () => {}); // the child may exit before it has read everything

    if (child.pid) onChild?.(child.pid);
    if (signal?.aborted) onAbort();
    signal?.addEventListener('abort', onAbort);
    child.stdin.end(input);
  });
}
