#!/usr/bin/env node
/* eslint-disable i18next/no-literal-string -- regex sources for a dev hook, not app copy */
// Claude Code PreToolUse hook: blocks a Bash command that would ship iOS and
// Android together. CLAUDE.md says to ask which platform(s) before any deploy,
// but every `cc` launch skips permission prompts, so nothing else would stop it.
//
// Blocked: `npm run ship:all`; `ship-ios` and `ship-android` chained in one
// command; the Deploy iOS and Deploy Android workflows started in one command;
// `gh workflow run qa` without `platform=ios|android` (it defaults to `all`).
// `ship-qa.sh` is not matched: it exits 2 without --platform by itself.
//
// Matching is anchored to a command start (line start, or after ; & | or `(`),
// so prose that only mentions a command does not match. A command inside
// `bash -c "..."` or a separate Bash call per platform is not caught.

let input = '';
process.stdin.on('data', d => (input += d));
process.stdin.on('end', () => {
  try {
    const data = JSON.parse(input);
    if (data.tool_name !== 'Bash') return;
    // join `\`-continued lines so `gh workflow run ... \ -f platform=ios` is one command
    const command = ((data.tool_input && data.tool_input.command) || '').replace(/\\\n/g, ' ');

    const start = '(^|[;&|(])\\s*';
    const runner = '(?:(?:npm|pnpm|yarn|bun)(?:\\s+run)?\\s+|(?:bash|sh)\\s+)?';
    const end = '(?=\\s|$|[;&|)])';
    const ship = p => new RegExp(`${start}${runner}(?:ship:${p}|\\S*ship-${p}\\.sh)${end}`, 'm');

    const shipAll = new RegExp(`${start}(?:npm|pnpm|yarn|bun)(?:\\s+run)?\\s+ship:all${end}`, 'm');
    const bothShips = ship('ios').test(command) && ship('android').test(command);
    const run = name => new RegExp(`${start}gh\\s+workflow\\s+run\\s+["']?${name}\\b`, 'mi');
    const bothWorkflows = run('deploy[- ]ios').test(command) && run('deploy[- ]android').test(command);
    const workflow = run('qa');
    const workflowAll = workflow.test(command) && !/platform=(?:ios|android)\b/.test(command);

    if (shipAll.test(command) || bothShips || bothWorkflows || workflowAll) {
      process.stdout.write(JSON.stringify({
        decision: 'block',
        reason: 'BLOCKED: this ships iOS and Android together. Ask the user which platform(s) to deploy, then run one platform per command (ship:ios, ship:android, `gh workflow run deploy-ios.yml|deploy-android.yml`, or `gh workflow run qa.yml -f platform=ios|android`).',
      }));
    }
  } catch (e) {}
});
