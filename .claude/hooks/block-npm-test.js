#!/usr/bin/env node
/* eslint-disable i18next/no-literal-string -- regex sources for a dev hook, not app copy */
// Claude Code PreToolUse hook: blocks `npm test`, `npm t` and `npm run test`.
// The `test` script is `jest --watchAll`, which never exits, so the call hangs
// until the Bash timeout and returns nothing useful.
//
// Matching is anchored to a command start (line start, or after ; & | or `(`),
// optionally behind `VAR=value` assignments, so prose that only mentions the
// command does not match. `npm run test:ci` and the other `test:*` scripts pass.

let input = '';
process.stdin.on('data', d => (input += d));
process.stdin.on('end', () => {
  try {
    const data = JSON.parse(input);
    if (data.tool_name !== 'Bash') return;
    const command = ((data.tool_input && data.tool_input.command) || '').replace(/\\\n/g, ' ');

    const watch = /(^|[;&|(])\s*(?:\w+=\S*\s+)*npm\s+(?:t|test|run\s+test)(?=\s|$|[;&|)])/m;
    if (watch.test(command)) {
      process.stdout.write(JSON.stringify({
        decision: 'block',
        reason: 'BLOCKED: `npm test` is `jest --watchAll` and never exits. Run `npm run test:ci`, or one file with `npx jest --ci --forceExit <path>`.',
      }));
    }
  } catch (e) {}
});
