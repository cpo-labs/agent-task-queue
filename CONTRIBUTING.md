# Contributing

Bug reports and small pull requests are welcome. For a larger change, please open
an issue first.

```sh
npm ci
npm run check
npm test
```

`check` runs the TypeScript compiler over the JavaScript files. The tests take a
few seconds and need no Claude account: `test/fake-agent.js` plays back scripted
turns.

A few rules keep the project small:

- No runtime dependencies.
- Only `src/queue.js` moves task files.
- Test through `Queue`, `runQueue` or the command line, not through internals.
- If the output of `taskq demo` changes, run `npm run demo:image`. A test compares
  the image in the README with the real output.

Where things are:

| File | Content |
|---|---|
| `src/task.js` | the file format |
| `src/queue.js` | folders and state changes |
| `src/runner.js` | the loop, and where a task goes after a turn |
| `src/agent.js` | one call to Claude Code |
| `src/check.js` | the done check |
| `src/failures.js` | sorting failures |
| `src/prompt.js` | what the agent is told |
| `stub/claude-stub.js` | the stand-in for the demo |
