# agent-task-queue

[![CI](https://github.com/cpo-labs/agent-task-queue/actions/workflows/ci.yml/badge.svg)](https://github.com/cpo-labs/agent-task-queue/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A queue of Markdown task files that Claude Code works through one at a time: it
pauses a task when it has a question, checks the result, and leaves the final
review to you.

![Terminal output of taskq demo: three tasks run, one asks a question, one is sent back by the done check, all are approved](docs/images/demo.svg)

This is the real output of `taskq demo`. The demo uses a scripted stub in place
of Claude, so it needs no account and costs nothing.

## Quick start

You need Node.js 22 or newer on macOS or Linux. There are no runtime
dependencies. The package is not on npm, so install it from a clone:

```sh
git clone https://github.com/cpo-labs/agent-task-queue.git
cd agent-task-queue
npm link
```

Run the demo in any folder. It creates `taskq-demo/`, and you can read every
file it leaves there:

```sh
taskq demo
```

For real work you also need [Claude Code](https://code.claude.com/docs/en/overview),
installed and logged in. In your project:

```sh
taskq init
taskq add --title "Add an .editorconfig" --accept "It sets UTF-8 and LF line endings" --verify "test -s .editorconfig"
taskq run
taskq status
```

Then read the task file in `tasks/review/`, look at the changes, and decide:

```sh
taskq approve add-an-editorconfig
taskq answer add-an-editorconfig "Use tabs for the Makefile"
```

`approve` ends the task. `answer` sends it back with your note, in the same
Claude session. `taskq help` lists all commands.

## Why files and not a database

- **The folder is the state.** `ls tasks/waiting` shows what needs you. There is
  no second place that could disagree.
- **One file tells the whole story.** The task, the agent's questions, your
  answers, its reports and the check results are in the same Markdown file.
- **A crash leaves something you can read.** A state change is one rename. If the
  runner dies, the task is still in `running/`, and the next run resumes it.
- **You can fix things by hand.** Edit a task, or `mv` a file to another folder
  while no runner is active.
- **Git works.** Task files can be diffed, reviewed and committed with the code
  they are about.

The price: one runner per workspace, and no queries beyond what `grep` can do.

## Task format

```markdown
---
title: Write down one date format
acceptance:
  - docs/dates.md names exactly one format and shows an example
  - It says which time zone applies
verify:
  - test -s docs/dates.md
---

Logs, exports and file names use different date formats. Pick one and
document it in `docs/dates.md`.
```

| Field | | Meaning |
|---|---|---|
| `title` | required | One line. |
| `acceptance` | required | What must be true at the end. The done check goes through this list. |
| `verify` | | Shell commands that must exit with 0. The runner runs them, not the agent. |
| `priority` | | 1 runs first, 9 last. Default 5. Within a priority, the oldest task runs first. |
| `model` | | Overrides `agent.model` from `taskq.json`. |
| `cwd` | | Folder to work in, relative to the workspace. |
| `on_question` | | `ask` (default) pauses the task. `assume` tells the agent to decide and list its assumptions. |

The runner adds `created`, `session`, `session_cost`, `retries` and `rounds`, and
a log at the end of the file. The frontmatter is a small subset of YAML: text,
numbers, and lists with one item per line. Anything else is an error with a line
number, so a misspelled `acceptence` cannot pass unnoticed.

Three complete tasks are in [examples/](examples).

## How a task moves

```mermaid
stateDiagram-v2
    [*] --> queue: taskq add
    queue --> running: taskq run
    running --> review: done check passed
    running --> waiting: question, or still not done after 3 tries
    running --> queue: open points, retry, limit, crash
    running --> failed: permanent error
    queue --> failed: unusable task file
    waiting --> queue: taskq answer
    review --> queue: taskq answer
    failed --> queue: taskq answer
    review --> done: taskq approve
    done --> [*]
```

**Done check.** When the agent says it is finished, the runner first runs the
`verify` commands. If they pass, a second Claude call that can only read files
compares the result with the acceptance criteria. Open points go back to the
agent, twice by default. After that the task waits for you. If the reviewer
fails or gives no clear verdict, the task goes to review and says so.

**Failures** are sorted by what should happen next:

| Kind | Example | What happens |
|---|---|---|
| Limit | session limit reached, budget used up | The run stops and the task stays in the queue. With `--watch` it tries again every 30 minutes. |
| Setup | not logged in, no credit, `claude` not found | The run stops and the task stays in the queue. |
| Transient | overloaded, network error, timeout | Up to 3 retries with a growing delay, then `failed/`. |
| Permanent | everything else | `failed/` |

**Budget.** The run stops when the agent calls of the last 24 hours add up to
10 USD. What is left is also passed to each call as `--max-budget-usd`. The
amounts are the estimates that Claude Code reports. On a subscription they are
not what you pay, but they still work as a brake.

**Run log.** `tasks/events.jsonl` has one line per state change and per agent
call, with its cost.

**Notifications.** `taskq run` prints when a task needs you. If
`TASKQ_WEBHOOK_URL` is set, it also posts each of these messages there as JSON
with the fields `event`, `task`, `text` and `at`. For another channel, add a
function to [src/notify.js](src/notify.js).

## Security

An unattended agent changes files while you are not looking. These are the
defaults, and what they do not cover:

- **Permissions are an allowlist.** The runner starts Claude Code with
  `--permission-mode dontAsk`, and `Edit(*)` and `Write(*)` as the only allowed
  tools. The agent can read and edit files in the workspace and run commands that
  Claude Code considers read-only. Everything else is denied, and denied calls
  are listed in the report.
- **You extend the list in `taskq.json`**, for example with
  `"allowedTools": ["Edit(*)", "Write(*)", "Bash(npm test)"]`. The syntax is that
  of Claude Code's [permission rules](https://code.claude.com/docs/en/permissions).
  `--dangerously-skip-permissions` is never used. The setting
  `"permissionMode": "bypassPermissions"` has the same effect and belongs in a
  container only.
- **The agent may not edit `taskq.json` or `tasks/`**, so that it cannot widen its
  own permissions or approve its own work. This is a deny rule for Claude Code's
  file tools. A shell command that you allow can get around it.
- **`verify` commands run without a sandbox**, with your user's rights. They come
  from the task file, so treat task files like scripts. `npm test` also runs code
  the agent has just written, even if the agent itself may not run anything.
- **The environment is filtered.** The agent and the verify commands see basic
  variables such as `PATH` and `HOME`. The agent also gets Claude and proxy
  settings. Other variables need to be listed in `agent.passEnv`.
- **Your Claude Code setup applies.** User and project settings, hooks and MCP
  servers are active, and in this mode Claude Code does not ask whether you trust
  a folder. Do not run the queue in a repository you do not trust.
- **Text the agent reads can try to steer it.** The done check is another model
  call and not a security boundary. The review is yours: read the diff.
- **Task files keep what the agent and the commands print.** Look through them
  before you commit them to a public repository.

For stronger isolation, run the whole queue in a container or use Claude Code's
[sandbox](https://code.claude.com/docs/en/sandboxing).

## Settings

`taskq init` writes `taskq.json` with all defaults:

| Setting | Default | Meaning |
|---|---|---|
| `agent.command` | `["claude"]` | Program and fixed arguments. |
| `agent.model` | empty | Model for tasks without one. Empty means Claude Code's default. |
| `agent.permissionMode` | `dontAsk` | See [Security](#security). |
| `agent.allowedTools`, `agent.disallowedTools` | `Edit(*)`, `Write(*)`; none | Permission rules. |
| `agent.passEnv` | none | Names of extra environment variables to pass on. |
| `agent.timeoutMinutes` | 60 | For one agent call or one verify command. |
| `check.reviewer` | `true` | `false` leaves only the `verify` commands. |
| `check.model` | `haiku` | Model of the reviewer. |
| `check.maxRounds` | 2 | How often a task goes back to the agent before it waits for you. |
| `budget.usd`, `budget.hours` | 10, 24 | Limit for the sum of all calls in this time. |
| `retry.max`, `retry.delaySeconds` | 3, 30 | For transient failures. The delay doubles each time. |
| `watch.pollSeconds`, `watch.limitPauseMinutes` | 10, 30 | For `taskq run --watch`. |

## Limits

- One task at a time, all in the same working tree. Changes of several tasks add
  up until you commit. There are no branches or worktrees per task.
- One runner per workspace, on one machine. A lock file enforces it.
- Resuming needs the session files that Claude Code keeps on this machine. If
  they are gone, the task starts a new session with the full log as context.
- The cost of a call that was killed or timed out is unknown and missing from the
  budget.
- Failures are recognized by their message. If Claude Code changes the wording, a
  limit can end up as a permanent failure. `taskq answer` brings the task back.
- The automated tests use a scripted agent. They do not call Claude Code. A small
  real task was run by hand before the first release.
- Windows is not supported.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Licensed under [MIT](LICENSE).
