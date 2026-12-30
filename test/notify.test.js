import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { notifyAll, webhookNotifier } from '../src/notify.js';

test('the webhook gets JSON, and a failing notifier only causes a warning', async (t) => {
  /** @type {any[]} */
  const received = [];
  const server = createServer(async (request, response) => {
    received.push(JSON.parse((await request.toArray()).join('')));
    response.writeHead(received.length === 1 ? 200 : 500).end();
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());

  /** @type {string[]} */
  const warnings = [];
  const notify = notifyAll([webhookNotifier(`http://127.0.0.1:${port}/`)], (message) => warnings.push(message));
  await notify({ event: 'waiting', task: 'a', text: 'Which one?' });
  await notify({ event: 'stopped', text: 'limit' });

  assert.equal(received[0].text, 'a | waiting | Which one?');
  assert.equal(received[0].event, 'waiting');
  assert.deepEqual(warnings, ['notification failed: the webhook answered with status 500']);
});
