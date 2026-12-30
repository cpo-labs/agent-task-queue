// The run log: one JSON line per event in tasks/events.jsonl. Append-only.
// It is the source for the budget, and the place to look when you ask
// "what happened last night".

import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** @typedef {{ at: string, event: string, task?: string, cost_usd?: number | null, [key: string]: unknown }} Event */

/** @param {string} dir */
const fileIn = (dir) => join(dir, 'events.jsonl');

/**
 * @param {string} dir
 * @param {Omit<Event, 'at'>} event
 */
export function appendEvent(dir, event) {
  appendFileSync(fileIn(dir), `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`);
}

/** @param {string} dir @returns {Event[]} */
export function readEvents(dir) {
  if (!existsSync(fileIn(dir))) return [];
  return readFileSync(fileIn(dir), 'utf8').split('\n').flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return []; // the empty last line, or one cut off by a crash
    }
  });
}

/**
 * Cost of all agent calls in the last hours.
 * @param {string} dir
 * @param {number} hours
 */
export function spentUsd(dir, hours) {
  const since = Date.now() - hours * 3_600_000;
  return readEvents(dir)
    .filter((event) => Date.parse(event.at) >= since)
    .reduce((sum, event) => sum + (event.cost_usd ?? 0), 0);
}
