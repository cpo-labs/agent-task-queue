// One call to `claude -p`. Builds the arguments, reads the event stream, and
// reports either the agent's final text or a classified failure.

import { classifyFailure } from './failures.js';
import { pickEnv, run } from './process.js';

/** @typedef {import('./config.js').Config} Config */
/** @typedef {import('./failures.js').FailureKind} FailureKind */

/** Below this a call cannot do anything useful. */
export const MIN_BUDGET_USD = 0.01;

const AGENT_ENV = [
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CONFIG_DIR',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS',
];

/**
 * @typedef {object} AgentCall
 * @property {Config['agent']} agent
 * @property {string} cwd
 * @property {string} prompt
 * @property {string} [model]
 * @property {number} maxUsd
 * @property {{ id: string, resume: boolean, instructions: string, protect: string[] }} [session]
 *   Without a session the call is a one-off that can only read files.
 * @property {AbortSignal} [signal]
 * @property {(tool: string, target: string) => void} [onTool]
 * @property {(pid: number | undefined) => void} [onChild]
 */
/**
 * @typedef {object} AgentResult
 * @property {boolean} ok
 * @property {string} text final answer, or the error message
 * @property {FailureKind | 'aborted' | 'session-lost'} [failure]
 * @property {number | null} totalUsd as reported by Claude Code: covers the whole session, not only this call
 * @property {string[]} denied tool calls that the permissions blocked
 */

/** @param {AgentCall} call @returns {Promise<AgentResult>} */
export async function callAgent(call) {
  const [command, ...fixedArgs] = call.agent.command;
  /** @type {any} */
  let result = null;

  const child = await run({
    command,
    args: [...fixedArgs, ...buildArgs(call)],
    cwd: call.cwd,
    env: pickEnv([...AGENT_ENV, ...call.agent.passEnv]),
    input: call.prompt,
    timeoutMs: call.agent.timeoutMinutes * 60_000,
    signal: call.signal,
    onChild: call.onChild,
    onLine: (line) => {
      const event = parseJson(line);
      if (event?.type === 'result') result = event;
      if (event?.type !== 'assistant' || !Array.isArray(event.message?.content)) return;
      for (const part of event.message.content) {
        if (part?.type === 'tool_use') call.onTool?.(String(part.name), toolTarget(part.input));
      }
    },
  });

  const base = {
    totalUsd: typeof result?.total_cost_usd === 'number' ? result.total_cost_usd : null,
    denied: (Array.isArray(result?.permission_denials) ? result.permission_denials : [])
      .map((/** @type {any} */ denial) => `${denial.tool_name} ${toolTarget(denial.tool_input)}`.trim()),
  };
  if (child.failure === 'aborted') return { ...base, ok: false, failure: 'aborted', text: 'interrupted' };
  if (child.failure === 'timeout') {
    return { ...base, ok: false, failure: 'transient', text: `timed out after ${call.agent.timeoutMinutes} minutes` };
  }
  if (child.failure === 'spawn') {
    return { ...base, ok: false, failure: 'setup', text: `cannot start the agent "${command}": ${child.stderr}` };
  }
  if (child.code === 0 && result && !result.is_error) {
    return { ...base, ok: true, text: String(result.result ?? '').trim() };
  }

  const text = [result?.result, ...(result?.errors ?? []), result?.subtype !== 'success' && result?.subtype, child.stderr]
    .filter(Boolean).join('\n').trim().slice(0, 2_000)
    || (child.code === 0 ? 'the agent ended without a result' : `the agent exited with code ${child.code}`);
  const lost = call.session?.resume && /no conversation found|session.{0,60}not found/i.test(text);
  return { ...base, ok: false, failure: lost ? 'session-lost' : classifyFailure(text), text };
}

/** @param {AgentCall} call */
function buildArgs({ agent, model, maxUsd, session }) {
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--max-budget-usd', maxUsd.toFixed(2)];
  if (model) args.push('--model', model);
  if (!session) {
    return [...args, '--no-session-persistence', '--permission-mode', 'dontAsk', '--tools', 'Read,Glob,Grep', '--strict-mcp-config'];
  }
  args.push(session.resume ? '--resume' : '--session-id', session.id);
  args.push('--append-system-prompt', session.instructions);
  args.push('--permission-mode', agent.permissionMode);
  if (agent.allowedTools.length) args.push('--allowedTools', ...agent.allowedTools);
  // "//" starts an absolute path in a permission rule.
  // Brackets in a folder name would be read as a pattern and switch the rule off.
  const protect = session.protect.map((path) => `Edit(/${path.replace(/[[\]]/g, '\\$&')})`);
  return [...args, '--disallowedTools', ...protect, ...agent.disallowedTools];
}

/** The first line of what a tool call is about. @param {any} input */
function toolTarget(input) {
  return String(input?.file_path ?? input?.command ?? input?.pattern ?? input?.path ?? '').split('\n')[0];
}

/** @param {string} line */
function parseJson(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}
