// taskq.json: defaults, validation, and finding the workspace.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { TaskError } from './task.js';

export const CONFIG_FILE = 'taskq.json';

export const DEFAULTS = {
  agent: {
    /** The program to start, with fixed arguments. */
    command: ['claude'],
    /** Model for tasks that do not name one. Empty: Claude Code decides. */
    model: '',
    permissionMode: 'dontAsk',
    /** @type {string[]} */
    allowedTools: ['Edit(*)', 'Write(*)'],
    /** @type {string[]} */
    disallowedTools: [],
    /** Names of extra environment variables the agent and the verify commands may see. @type {string[]} */
    passEnv: [],
    timeoutMinutes: 60,
  },
  check: { reviewer: true, model: 'haiku', maxRounds: 2 },
  budget: { usd: 10, hours: 24 },
  retry: { max: 3, delaySeconds: 30 },
  watch: { pollSeconds: 10, limitPauseMinutes: 30 },
};

/** @typedef {typeof DEFAULTS} Config */

const PERMISSION_MODES = ['dontAsk', 'acceptEdits', 'auto', 'plan', 'manual', 'default', 'bypassPermissions'];

/**
 * The nearest folder with a taskq.json, starting at `from` and going up.
 * @param {string} from
 */
export function findWorkspace(from) {
  for (let dir = resolve(from); ; dir = dirname(dir)) {
    if (existsSync(join(dir, CONFIG_FILE))) return dir;
    if (dir === dirname(dir)) throw new TaskError(`no ${CONFIG_FILE} here or in a parent folder (run "taskq init")`);
  }
}

/** @param {string} root @returns {Config} */
export function loadConfig(root) {
  const file = join(root, CONFIG_FILE);
  let given;
  try {
    given = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new TaskError(`cannot read ${file}: ${/** @type {Error} */ (error).message}`);
  }
  const config = /** @type {Config} */ (merge(DEFAULTS, given, ''));
  if (!config.agent.command[0]) throw new TaskError(`${CONFIG_FILE}: "agent.command" is empty`);
  if (!PERMISSION_MODES.includes(config.agent.permissionMode)) {
    throw new TaskError(`${CONFIG_FILE}: "agent.permissionMode" must be one of ${PERMISSION_MODES.join(', ')}`);
  }
  return config;
}

/**
 * Lays the given values over the defaults. An unknown key or a wrong type is an
 * error: a mistyped permission setting must not be ignored.
 * @param {any} defaults
 * @param {any} given
 * @param {string} path
 * @returns {any}
 */
function merge(defaults, given, path) {
  const kind = kindOf(defaults);
  if (kindOf(given) !== kind) throw new TaskError(`${CONFIG_FILE}: "${path || 'the file'}" must be of type ${kind}`);
  if (kind === 'list' && given.some((/** @type {unknown} */ item) => typeof item !== 'string')) {
    throw new TaskError(`${CONFIG_FILE}: "${path}" must be a list of strings`);
  }
  if (kind === 'number' && !(given >= 0)) throw new TaskError(`${CONFIG_FILE}: "${path}" must not be negative`);
  if (kind !== 'object') return given;

  const merged = { ...defaults };
  for (const key of Object.keys(given)) {
    const name = path ? `${path}.${key}` : key;
    if (!Object.hasOwn(defaults, key)) throw new TaskError(`${CONFIG_FILE}: unknown setting "${name}"`);
    merged[key] = merge(defaults[key], given[key], name);
  }
  return merged;
}

/** @param {unknown} value */
function kindOf(value) {
  if (Array.isArray(value)) return 'list';
  return value === null ? 'null' : typeof value;
}
