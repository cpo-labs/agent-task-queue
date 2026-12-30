// Turns the real output of `taskq demo` into docs/images/demo.svg.
// A test compares the image with the current output, so it cannot go stale.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../bin/taskq.js', import.meta.url));
export const IMAGE_FILE = fileURLToPath(new URL('../docs/images/demo.svg', import.meta.url));

const FONT_SIZE = 13;
const CHAR_WIDTH = 7.8;
const LINE_HEIGHT = 19;
const PADDING = 20;
const TITLE_BAR = 34;

/** @type {Record<string, string>} ANSI code to SVG attributes */
const STYLES = {
  1: 'font-weight="bold" fill="#f0f6fc"',
  2: 'fill="#8b949e"',
  31: 'fill="#ff7b72"',
  32: 'fill="#7ee787"',
  33: 'fill="#e3b341"',
  36: 'fill="#79c0ff"',
};

/** Runs the demo in a new folder. */
export function demoOutput() {
  const cwd = mkdtempSync(join(tmpdir(), 'taskq-image-'));
  try {
    const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, 'demo'], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, FORCE_COLOR: '1' },
    });
    if (status !== 0) throw new Error(`the demo failed:\n${stdout}${stderr}`);
    return stdout;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

/** @param {string} output */
export function renderSvg(output) {
  const lines = output.trimEnd().split('\n');
  const longest = Math.max(...lines.map((line) => line.replace(/\x1b\[\d+m/g, '').length));
  const width = Math.ceil(longest * CHAR_WIDTH + 2 * PADDING);
  const height = TITLE_BAR + lines.length * LINE_HEIGHT + PADDING;
  const rows = lines.map((line, i) => renderLine(line, TITLE_BAR + (i + 1) * LINE_HEIGHT - 5)).filter(Boolean);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="Terminal output of taskq demo">
<rect width="100%" height="100%" rx="8" fill="#0d1117"/>
<circle cx="20" cy="17" r="5" fill="#30363d"/><circle cx="37" cy="17" r="5" fill="#30363d"/><circle cx="54" cy="17" r="5" fill="#30363d"/>
<g font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace" font-size="${FONT_SIZE}" fill="#c9d1d9" xml:space="preserve">
${rows.join('\n')}
</g>
</svg>
`;
}

/**
 * Each piece gets a fixed position and length, so columns line up in any font.
 * @param {string} line
 * @param {number} y
 */
function renderLine(line, y) {
  let column = 0;
  let style = '';
  let svg = '';
  for (const part of line.split(/(\x1b\[\d+m)/)) {
    const code = part.match(/^\x1b\[(\d+)m$/)?.[1];
    if (code !== undefined) {
      style = code === '0' ? '' : `${style.includes('fill') && code === '1' ? '' : style} ${STYLES[code]}`.trim();
      continue;
    }
    for (const [word] of part.matchAll(/\S+(?: \S+)*/g)) {
      const start = column + part.indexOf(word);
      svg += `<text x="${round(PADDING + start * CHAR_WIDTH)}" y="${y}" textLength="${round(word.length * CHAR_WIDTH)}"${style && ` ${style}`}>${escape(word)}</text>`;
    }
    column += part.length;
  }
  return svg;
}

/** @param {number} value */
const round = (value) => Number(value.toFixed(1));

/** @param {string} text */
const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(IMAGE_FILE, renderSvg(demoOutput()));
  console.log(`Wrote ${IMAGE_FILE}`);
}
