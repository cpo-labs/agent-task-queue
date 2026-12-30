// The task file format: flat frontmatter, a description, and a log of what happened.
// The parser is strict on purpose. A typo such as "acceptence" should be an
// error before the agent starts, not a criterion that nobody ever checks.

import { isAbsolute, relative, resolve } from 'node:path';

/** @typedef {'queue'|'running'|'waiting'|'review'|'done'|'failed'} State */
/** @typedef {'question'|'answer'|'result'|'check'|'error'} EntryKind */
/** @typedef {{ kind: EntryKind, at: string, text: string }} Entry */
/**
 * @typedef {object} Meta
 * @property {string} title
 * @property {string[]} acceptance
 * @property {string[]} [verify]
 * @property {number} [priority]
 * @property {string} [model]
 * @property {string} [cwd]
 * @property {string} [on_question]
 * @property {string} [created]
 * @property {string} [session]
 * @property {number} [session_cost]
 * @property {number} [retries]
 * @property {number} [rounds]
 */
/** @typedef {{ id: string, state: State, meta: Meta, description: string, log: Entry[] }} Task */

/** @type {Record<string, 'text'|'number'|'list'>} */
const FIELDS = {
  title: 'text',
  acceptance: 'list',
  verify: 'list',
  priority: 'number',
  model: 'text',
  cwd: 'text',
  on_question: 'text',
  // Written by the runner:
  created: 'text',
  session: 'text',
  session_cost: 'number',
  retries: 'number',
  rounds: 'number',
};

const LOG_MARKER = '<!-- taskq log -->';
const ENTRY_HEADING = /^### (question|answer|result|check|error) (\S+)$/;

/** An error the user can fix. The CLI prints the message without a stack trace. */
export class TaskError extends Error {}

/**
 * @param {string} text
 * @param {string} id
 * @param {State} state
 * @returns {Task}
 */
export function parseTask(text, id, state) {
  const lines = text.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n').split('\n');
  if (lines[0].trimEnd() !== '---') throw new TaskError('line 1: the file must start with "---"');
  const end = lines.findIndex((line, i) => i > 0 && line.trimEnd() === '---');
  if (end === -1) throw new TaskError('the frontmatter has no closing "---"');

  const meta = validate(parseFrontmatter(lines.slice(1, end)));
  const body = lines.slice(end + 1);
  const marker = body.lastIndexOf(LOG_MARKER);
  return {
    id,
    state,
    meta,
    description: body.slice(0, marker === -1 ? undefined : marker).join('\n').trim(),
    log: marker === -1 ? [] : parseLog(body.slice(marker + 1), end + marker + 3),
  };
}

/** @param {Task} task */
export function formatTask({ meta, description, log }) {
  const values = /** @type {Record<string, unknown>} */ (meta);
  const out = ['---'];
  for (const key of Object.keys(FIELDS)) {
    const value = values[key];
    if (value === undefined) continue;
    if (Array.isArray(value)) out.push(`${key}:`, ...value.map((item) => `  - ${quote(item)}`));
    else out.push(`${key}: ${typeof value === 'number' ? value : quote(String(value))}`);
  }
  out.push('---', '');
  if (description) out.push(description, '');
  if (log.length) out.push(LOG_MARKER, '');
  for (const entry of log) {
    // Quoting every line means text from the agent can never pass for a heading,
    // so it cannot fake an answer from you.
    const quoted = entry.text.trim().split('\n').map((line) => `> ${line}`.trimEnd());
    out.push(`### ${entry.kind} ${entry.at}`, '', ...quoted, '');
  }
  return out.join('\n');
}

/**
 * @param {EntryKind} kind
 * @param {string} text
 * @returns {Entry}
 */
export function entry(kind, text) {
  const at = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  return { kind, at, text: text.replaceAll('\r\n', '\n').trim() || '(empty)' };
}

/** @param {string[]} lines */
function parseFrontmatter(lines) {
  /** @type {Record<string, any>} */
  const meta = {};
  /** @type {string[] | null} */
  let list = null;

  lines.forEach((line, index) => {
    /** @param {string} message */
    const fail = (message) => new TaskError(`line ${index + 2}: ${message}`);
    if (!line.trim() || line.trimStart().startsWith('#')) return;

    const item = line.match(/^\s*-\s+(.*)$/);
    if (item) {
      if (!list) throw fail('list item without a list field above it');
      list.push(unquote(item[1], fail));
      return;
    }

    const pair = line.match(/^([A-Za-z_]+):(.*)$/);
    if (!pair) throw fail(`cannot read "${line.trim()}" (only "key: value" and "- item" are supported)`);
    const [, key, raw] = pair;
    const type = Object.hasOwn(FIELDS, key) ? FIELDS[key] : undefined;
    if (!type) throw fail(`unknown field "${key}" (known: ${Object.keys(FIELDS).join(', ')})`);
    if (key in meta) throw fail(`"${key}" appears twice`);

    if (type === 'list') {
      if (raw.trim()) throw fail(`"${key}" is a list: put each item on its own line, starting with "- "`);
      list = meta[key] = [];
      return;
    }
    list = null;
    const value = unquote(raw, fail);
    if (!value) throw fail(`"${key}" has no value`);
    meta[key] = type === 'number' ? Number(value) : value;
    if (type === 'number' && !Number.isFinite(meta[key])) throw fail(`"${key}" must be a number`);
  });
  return meta;
}

/**
 * @param {Record<string, any>} meta
 * @returns {Meta}
 */
function validate(meta) {
  if (!meta.title) throw new TaskError('"title" is missing');
  if (!meta.acceptance?.length) {
    throw new TaskError('"acceptance" is missing: list at least one criterion that says when the task is done');
  }
  if ([...meta.acceptance, ...(meta.verify ?? [])].some((item) => !item)) throw new TaskError('a list item is empty');
  if (meta.priority !== undefined && !(Number.isInteger(meta.priority) && meta.priority >= 1 && meta.priority <= 9)) {
    throw new TaskError('"priority" must be a whole number from 1 (first) to 9 (last)');
  }
  if (meta.on_question !== undefined && !['ask', 'assume'].includes(meta.on_question)) {
    throw new TaskError('"on_question" must be "ask" or "assume"');
  }
  if (meta.cwd !== undefined) {
    const inside = relative('/w', resolve('/w', meta.cwd));
    if (isAbsolute(meta.cwd) || inside.split('/')[0] === '..') {
      throw new TaskError('"cwd" must be a folder inside the workspace');
    }
  }
  return /** @type {Meta} */ (meta);
}

/**
 * @param {string[]} lines
 * @param {number} firstLine line number of lines[0], for error messages
 */
function parseLog(lines, firstLine) {
  /** @type {{ kind: EntryKind, at: string, text: string[] }[]} */
  const log = [];
  lines.forEach((line, index) => {
    const heading = line.match(ENTRY_HEADING);
    if (heading) log.push({ kind: /** @type {EntryKind} */ (heading[1]), at: heading[2], text: [] });
    else if (line.startsWith('>') && log.length) log[log.length - 1].text.push(line.replace(/^> ?/, ''));
    else if (line.trim()) throw new TaskError(`line ${firstLine + index}: text in the log must be quoted with ">"`);
  });
  return log.map((item) => ({ ...item, text: item.text.join('\n') }));
}

/**
 * @param {string} raw
 * @param {(message: string) => TaskError} fail
 */
function unquote(raw, fail) {
  const value = raw.trim();
  if (!/^["']/.test(value)) return value.replace(/(^|\s)#(\s.*)?$/, '').trim();
  const quoted = value.match(/^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')(?:\s+#.*)?$/);
  if (!quoted) throw fail('a value that starts with a quote must end with the same quote');
  if (value[0] === "'") return quoted[1].slice(1, -1).replaceAll("''", "'");
  try {
    return String(JSON.parse(quoted[1]));
  } catch {
    throw fail('invalid escape in a double-quoted value');
  }
}

/** Quotes only where YAML needs it, so files stay readable. @param {string} value */
function quote(value) {
  const plain = /^[A-Za-z0-9./][^\n\t]*$/.test(value)
    && !/: |:$| #|\s$/.test(value)
    && !/^(true|false|null|yes|no|on|off|[\d.]+)$/i.test(value);
  return plain ? value : JSON.stringify(value);
}
