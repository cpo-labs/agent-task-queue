// Folders are the state. This is the only module that moves task files.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { appendEvent } from './events.js';
import { formatTask, parseTask, TaskError } from './task.js';

/** @typedef {import('./task.js').State} State */
/** @typedef {import('./task.js').Task} Task */
/** @typedef {{ id: string, state: State, problem: string }} BrokenTask a file that cannot be used as it is */
/** @typedef {{ patch?: Partial<import('./task.js').Meta>, entries?: import('./task.js').Entry[] }} Change */

/** @type {State[]} */
export const STATES = ['queue', 'running', 'waiting', 'review', 'done', 'failed'];

/** Every allowed state change. @type {Record<State, State[]>} */
const MOVES = {
  queue: ['running', 'failed'],
  running: ['queue', 'waiting', 'review', 'failed'],
  waiting: ['queue'],
  review: ['queue', 'done'],
  failed: ['queue'],
  done: [],
};

/** @param {Task | BrokenTask} item @returns {item is BrokenTask} */
export const isBroken = (item) => 'problem' in item;

export class Queue {
  /** @param {string} dir the folder that holds the state folders */
  constructor(dir) {
    this.dir = dir;
  }

  create() {
    for (const state of STATES) mkdirSync(join(this.dir, state), { recursive: true });
  }

  /**
   * Tasks in one state, in the order they will run.
   * @param {State} state
   * @returns {(Task | BrokenTask)[]}
   */
  list(state) {
    /** @param {Task | BrokenTask} item */
    const rank = (item) => (isBroken(item) ? 0 : item.meta.priority ?? 5);
    /** @param {Task | BrokenTask} item */
    const created = (item) => (isBroken(item) ? '' : item.meta.created ?? '');
    return this.#ids(state)
      .map((id) => this.#read(id, state))
      .sort((a, b) => rank(a) - rank(b) || compare(created(a), created(b)) || compare(a.id, b.id));
  }

  /** @param {string} id */
  find(id) {
    const states = this.#statesOf(id);
    if (!states.length) throw new TaskError(`no task "${id}" (see "taskq status")`);
    if (states.length > 1) throw new TaskError(`"${id}" is in ${states.join('/ and ')}/: delete or rename one of the files`);
    const item = this.#read(id, states[0]);
    if (isBroken(item)) throw new TaskError(`${item.state}/${id}.md: ${item.problem}`);
    return item;
  }

  /**
   * @param {string} id
   * @param {string} text contents of a task file
   */
  add(id, text) {
    const task = parseTask(text, id, 'queue');
    const [existing] = this.#statesOf(id);
    if (existing) throw new TaskError(`a task "${id}" already exists in ${existing}/`);
    const added = { ...task, meta: { ...task.meta, created: new Date().toISOString() } };
    this.#write(added);
    appendEvent(this.dir, { event: 'add', task: id });
    return added;
  }

  /**
   * The one state change. The new content is written first and the move is a
   * single rename, so a crash leaves the file whole and in exactly one folder.
   * @param {Task} task
   * @param {State} to
   * @param {Change} [change]
   * @returns {Task}
   */
  move(task, to, change = {}) {
    if (!MOVES[task.state].includes(to)) {
      throw new TaskError(`"${task.id}" is in ${task.state}/ and cannot go to ${to}/`);
    }
    this.#assertFree(task.id, to);
    const updated = this.save(task, change);
    renameSync(this.#path(task.id, task.state), this.#path(task.id, to));
    appendEvent(this.dir, { event: 'move', task: task.id, from: task.state, to });
    return { ...updated, state: to };
  }

  /**
   * Changes a task without moving it.
   * @param {Task} task
   * @param {Change} change
   * @returns {Task}
   */
  save(task, { patch = {}, entries = [] }) {
    if (!existsSync(this.#path(task.id, task.state))) {
      throw new TaskError(`${task.state}/${task.id}.md is gone: something else moved or deleted it`);
    }
    const updated = { ...task, meta: { ...task.meta, ...patch }, log: [...task.log, ...entries] };
    this.#write(updated);
    return updated;
  }

  /**
   * Moves an unusable file to failed/ without changing a byte of it.
   * @param {BrokenTask} item
   */
  reject(item) {
    let name = item.id;
    for (let n = 2; existsSync(this.#path(name, 'failed')); n++) name = `${item.id}-${n}`;
    renameSync(this.#path(item.id, item.state), this.#path(name, 'failed'));
    appendEvent(this.dir, { event: 'move', task: name, from: item.state, to: 'failed', reason: item.problem });
  }

  /** @param {string} id @param {State} state @returns {Task | BrokenTask} */
  #read(id, state) {
    const elsewhere = this.#statesOf(id).filter((other) => other !== state);
    if (elsewhere.length) return { id, state, problem: `a task with the same name is in ${elsewhere[0]}/` };
    try {
      return parseTask(readFileSync(this.#path(id, state), 'utf8'), id, state);
    } catch (error) {
      if (error instanceof TaskError) return { id, state, problem: error.message };
      throw error;
    }
  }

  /** @param {Task} task */
  #write(task) {
    const temporary = join(this.dir, task.state, `.${task.id}.tmp`);
    writeFileSync(temporary, formatTask(task));
    renameSync(temporary, this.#path(task.id, task.state));
  }

  /** @param {string} id @param {State} state */
  #assertFree(id, state) {
    if (existsSync(this.#path(id, state))) throw new TaskError(`${state}/${id}.md already exists`);
  }

  /** @param {State} state */
  #ids(state) {
    const folder = join(this.dir, state);
    if (!existsSync(folder)) throw new TaskError(`${folder} is missing (run "taskq init")`);
    return readdirSync(folder, { withFileTypes: true })
      .filter((file) => file.isFile() && file.name.endsWith('.md') && !file.name.startsWith('.'))
      .map((file) => file.name.slice(0, -'.md'.length));
  }

  /** Compares names instead of building a path, so an id like "../x" finds nothing. @param {string} id */
  #statesOf(id) {
    return STATES.filter((state) => this.#ids(state).includes(id));
  }

  /** @param {string} id @param {State} state */
  #path(id, state) {
    return join(this.dir, state, `${id}.md`);
  }
}

/** @param {string} a @param {string} b */
function compare(a, b) {
  return a < b ? -1 : Number(a > b);
}
