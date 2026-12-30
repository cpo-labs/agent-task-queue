// Terminal output: aligned columns and a little color.

/** @type {Record<string, number>} */
const COLORS = { start: 36, resume: 36, waiting: 33, review: 32, done: 32, failed: 31, stopped: 31, retry: 33 };

const { FORCE_COLOR, NO_COLOR } = process.env;
const useColor = FORCE_COLOR ? FORCE_COLOR !== '0' : !NO_COLOR && Boolean(process.stdout.isTTY);

/** @param {string} text @param {number | undefined} code */
const paint = (text, code) => (useColor && code ? `\x1b[${code}m${text}\x1b[0m` : text);

/** @param {string} text */
export const bold = (text) => paint(text, 1);

/** @param {string} text */
export const dim = (text) => paint(text, 2);

/** @param {string} text @param {string} word the state or event that sets the color */
export const colored = (text, word) => paint(text, COLORS[word]);

/** @param {string} text */
export const print = (text) => console.log(clean(text));

/** One progress line. @param {string} task @param {string} word @param {string} text */
export function printRow(task, word, text) {
  print(`${task.padEnd(14)} ${colored(word.padEnd(11), word)} ${text}`);
}

/**
 * Text from the agent can contain control characters that move the cursor or
 * rewrite the screen. Everything except our own colors is removed.
 * @param {string} text
 */
function clean(text) {
  return text.replace(/\x1b(?!\[\d*m)|[\x00-\x08\x0b-\x1a\x1c-\x1f\x7f-\x9f]/g, '');
}
