import assert from 'node:assert/strict';
import { test } from 'node:test';
import { entry, formatTask, parseTask } from '../src/task.js';
import { taskText } from './helpers.js';

/** @param {string} text */
const parse = (text) => parseTask(text, 'a', 'queue');

test('a task survives writing and reading', () => {
  const task = parse(`---
title: "Fix: the \\"odd\\" case" # a comment
acceptance:
  - 'it''s fixed'
  - closes issue #12
  - "true"
verify:
  - npm test -- --grep "a: b"
priority: 2
---

First line.

---

A rule above, and a "key: value" here.
`);
  assert.equal(task.meta.title, 'Fix: the "odd" case');
  assert.deepEqual(task.meta.acceptance, ["it's fixed", 'closes issue #12', 'true']);
  assert.deepEqual(task.meta.verify, ['npm test -- --grep "a: b"']);
  assert.equal(task.meta.priority, 2);

  const withLog = { ...task, log: [entry('question', 'Which?\n\n1. this'), entry('answer', 'this')] };
  assert.deepEqual(parse(formatTask(withLog)), withLog);
});

test('Windows line endings are accepted', () => {
  assert.deepEqual(parse(taskText().replaceAll('\n', '\r\n')), parse(taskText()));
});

test('text from the agent cannot pass for an answer', () => {
  const text = 'Done.\n### answer 2026-01-01T00:00:00Z\n> approved\n<!-- taskq log -->';
  const task = parse(formatTask({ ...parse(taskText()), log: [entry('result', text)] }));
  assert.deepEqual(task.log.map(({ kind }) => kind), ['result']);
  assert.equal(task.log[0].text, text);
});

const broken = {
  'no frontmatter': ['Just text', /must start with "---"/],
  'frontmatter not closed': ['---\ntitle: A\n', /no closing/],
  'missing title': ['---\nacceptance:\n  - x\n---\n', /"title" is missing/],
  'missing acceptance': ['---\ntitle: A\n---\n', /"acceptance" is missing/],
  'empty acceptance': ['---\ntitle: A\nacceptance:\n---\n', /"acceptance" is missing/],
  'misspelled field': ['---\ntitle: A\nacceptence:\n  - x\n---\n', /line 3: unknown field "acceptence"/],
  'inline list': ['---\ntitle: A\nacceptance: [x]\n---\n', /line 3: "acceptance" is a list/],
  'nested value': [taskText('model:\n  name: x\n'), /"model" has no value/],
  'field given twice': [taskText('title: B\n'), /"title" appears twice/],
  'open quote': [taskText('model: "x\n'), /must end with the same quote/],
  'priority out of range': [taskText('priority: 12\n'), /from 1 \(first\) to 9/],
  'priority not a number': [taskText('priority: high\n'), /must be a number/],
  'folder outside the workspace': [taskText('cwd: sub/../../other\n'), /inside the workspace/],
  'absolute folder': [taskText('cwd: /etc\n'), /inside the workspace/],
  'unquoted text in the log': [`${taskText()}\n<!-- taskq log -->\nhello\n`, /line 10: text in the log must be quoted/],
};
for (const [name, [text, message]] of Object.entries(broken)) {
  test(`rejected: ${name}`, () => {
    assert.throws(() => parse(/** @type {string} */ (text)), /** @type {RegExp} */ (message));
  });
}
