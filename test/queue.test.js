import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { readEvents } from '../src/events.js';
import { STATES } from '../src/queue.js';
import { entry } from '../src/task.js';
import { taskText, workspace } from './helpers.js';

test('a move changes the folder, keeps the content and is logged', (t) => {
  const { queue } = workspace(t);
  const added = queue.add('a', taskText());
  const running = queue.move(added, 'running', { patch: { session: 's1' } });
  queue.move(running, 'waiting', { entries: [entry('question', 'Which one?')] });

  assert.deepEqual(STATES.filter((state) => queue.list(state).length), ['waiting']);
  const task = queue.find('a');
  assert.equal(task.state, 'waiting');
  assert.equal(task.meta.session, 's1');
  assert.equal(task.description, 'Do the thing.');
  assert.equal(task.log[0].text, 'Which one?');
  assert.deepEqual(readEvents(queue.dir).map(({ event, from, to }) => [event, from, to]), [
    ['add', undefined, undefined], ['move', 'queue', 'running'], ['move', 'running', 'waiting'],
  ]);
});

test('only the documented state changes are possible', (t) => {
  const { queue } = workspace(t);
  const allowed = {
    queue: ['running', 'failed'],
    running: ['queue', 'waiting', 'review', 'failed'],
    waiting: ['queue'],
    review: ['queue', 'done'],
    done: [],
    failed: ['queue'],
  };
  for (const from of STATES) {
    for (const to of STATES) {
      const id = `${from}-${to}`;
      writeFileSync(join(queue.dir, from, `${id}.md`), taskText());
      if (/** @type {string[]} */ (allowed[from]).includes(to)) {
        assert.equal(queue.move(queue.find(id), to).state, to);
      } else {
        assert.throws(() => queue.move(queue.find(id), to), /cannot go to/);
        assert.equal(queue.find(id).state, from);
      }
    }
  }
});

test('nothing is overwritten', (t) => {
  const { queue } = workspace(t);
  const task = queue.add('a', taskText());
  assert.throws(() => queue.add('a', taskText()), /already exists in queue/);
  writeFileSync(join(queue.dir, 'running', 'a.md'), 'other');
  assert.throws(() => queue.move(task, 'running'), /already exists/);
  assert.equal(readFileSync(join(queue.dir, 'running', 'a.md'), 'utf8'), 'other');
  assert.throws(() => queue.find('a'), /queue\/ and running\//);
});

test('a task that was moved away by hand is not recreated', (t) => {
  const { queue } = workspace(t);
  const task = queue.add('a', taskText());
  queue.move(task, 'running');
  assert.throws(() => queue.move(task, 'failed'), /is gone/);
  assert.equal(existsSync(join(queue.dir, 'queue', 'a.md')), false);
});

test('a task name cannot point outside the queue', (t) => {
  const { root, queue } = workspace(t);
  writeFileSync(join(root, 'secret.md'), taskText());
  assert.throws(() => queue.find('../../secret'), /no task/);
});

test('order: priority first, then age', (t) => {
  const { queue } = workspace(t);
  /** @param {string} id @param {string} created @param {string} [extra] */
  const put = (id, created, extra = '') => writeFileSync(join(queue.dir, 'queue', `${id}.md`), taskText(`created: ${created}\n${extra}`));
  put('a', '2026-01-03');
  put('b', '2026-01-02');
  put('c', '2026-01-04', 'priority: 1\n');
  assert.deepEqual(queue.list('queue').map(({ id }) => id), ['c', 'b', 'a']);
  assert.equal(readdirSync(join(queue.dir, 'queue')).length, 3);
});
