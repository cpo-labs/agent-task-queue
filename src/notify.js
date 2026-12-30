// Tells you when a task needs you. A notifier is a function that takes a
// Notice, so adding a channel means writing one function.

/**
 * @typedef {object} Notice
 * @property {'waiting' | 'review' | 'failed' | 'stopped'} event
 * @property {string} [task] missing for "stopped", which is about the whole run
 * @property {string} text
 */
/** @typedef {(notice: Notice) => void | Promise<void>} Notifier */

/**
 * Posts each notice as JSON. The "text" field is what many chat webhooks display.
 * @param {string} url
 * @returns {Notifier}
 */
export function webhookNotifier(url) {
  return async (notice) => {
    const text = [notice.task, notice.event, notice.text].filter(Boolean).join(' | ');
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...notice, text, at: new Date().toISOString() }),
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw new Error(`the webhook answered with status ${response.status}`);
  };
}

/**
 * Calls every notifier. One that fails is reported and never stops the queue.
 * @param {Notifier[]} notifiers
 * @param {(message: string) => void} warn
 * @returns {(notice: Notice) => Promise<void>}
 */
export function notifyAll(notifiers, warn) {
  return async (notice) => {
    for (const notifier of notifiers) {
      try {
        await notifier(notice);
      } catch (error) {
        warn(`notification failed: ${/** @type {Error} */ (error).message}`);
      }
    }
  };
}
