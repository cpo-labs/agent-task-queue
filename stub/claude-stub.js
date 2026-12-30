#!/usr/bin/env node
// A scripted stand-in for `claude -p`. It reads the same arguments, writes the
// same kind of event stream, and really creates files, but it only knows the
// tasks in examples/. Used by `taskq demo` and `taskq init --stub`.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const prompt = readFileSync(0, 'utf8');
const resumed = process.argv.includes('--resume');
const isReview = process.argv.includes('--no-session-persistence');
const task = prompt.match(/^# (?:Continue task|Task|Done check for task) ([a-z0-9-]+)/)?.[1] ?? '';

/** @type {Record<string, () => string>} */
const SCRIPT = {
  editorconfig() {
    write('.editorconfig', `root = true

[*]
charset = utf-8
end_of_line = lf
insert_final_newline = true
indent_style = space
indent_size = 2
`);
    return 'Added .editorconfig with UTF-8, LF, a final newline and two spaces.';
  },

  'date-format'() {
    if (!resumed) {
      return `The project has no exports yet, so the files do not tell me who reads them.
${JSON.stringify({ taskq: 'ask', question: 'Which date format do the readers need?', options: ['ISO 8601', 'day first'] })}`;
    }
    const answer = prompt.match(/### Reply from the human\n\n(.+)/)?.[1] ?? 'ISO 8601';
    write('docs/dates.md', `# Dates\n\nFormat: ${answer}. Example: \`2026-03-14T09:30:00Z\`.\n`);
    return `Wrote docs/dates.md with the format you chose: ${answer}.`;
  },

  // Forgets the second section at first, so that the done check has something to find.
  contributing() {
    const setup = '# Contributing\n\n## Setup\n\nPlaceholder: how to install the project.\n';
    write('CONTRIBUTING.md', resumed ? `${setup}\n## Tests\n\nPlaceholder: how to run the tests.\n` : setup);
    return resumed ? 'Added the missing section on tests.' : 'Wrote CONTRIBUTING.md.';
  },
};

const fail = JSON.stringify({ taskq: 'fail', reason: 'the stub only knows the tasks in examples/' });
const reply = isReview ? '{"taskq":"verdict","met":true}' : SCRIPT[task]?.() ?? fail;
emit({ type: 'assistant', message: { content: [{ type: 'text', text: reply }] } });
emit({ type: 'result', subtype: 'success', is_error: false, result: reply, total_cost_usd: 0, permission_denials: [] });

/** @param {string} path @param {string} content */
function write(path, content) {
  const file = resolve(path);
  emit({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: file } }] } });
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

/** @param {object} event */
function emit(event) {
  process.stdout.write(`${JSON.stringify(event)}\n`);
}
