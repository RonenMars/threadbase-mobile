/**
 * @jest-environment node
 *
 * Tests for .claude/hooks/block-multi-platform-deploy.js. Every `cc` launch
 * skips permission prompts, so this hook is the only thing between a "ship"
 * request and both stores. A false negative ships the wrong platform; a false
 * positive blocks a legitimate single-platform ship.
 */

'use strict';

const { spawnSync } = require('child_process');
const path = require('path');

const HOOK = path.resolve(__dirname, '../../../.claude/hooks/block-multi-platform-deploy.js');

function blocked(command, toolName = 'Bash') {
  const out = spawnSync('node', [HOOK], {
    input: JSON.stringify({ tool_name: toolName, tool_input: { command } }),
    encoding: 'utf8',
  }).stdout;
  return out.includes('"decision":"block"');
}

describe('block-multi-platform-deploy', () => {
  it.each([
    ['ship:all', 'npm run ship:all'],
    ['ship:all via pnpm', 'pnpm ship:all'],
    ['ship:all after cd', 'cd /tmp && npm run ship:all'],
    ['ship scripts chained', './scripts/ship-ios.sh && ./scripts/ship-android.sh'],
    ['ship scripts with ;', 'bash scripts/ship-ios.sh; bash scripts/ship-android.sh'],
    ['npm ship scripts chained', 'npm run ship:ios && npm run ship:android'],
    ['both deploy workflows chained', 'gh workflow run deploy-ios.yml && gh workflow run deploy-android.yml'],
    ['both deploy workflows by name', 'gh workflow run "Deploy iOS"; gh workflow run "Deploy Android"'],
    ['qa workflow by name', 'gh workflow run "QA (Firebase)" --ref main'],
    ['qa workflow, platform=all', 'gh workflow run qa.yml -f platform=all'],
    ['continued lines without a platform', 'gh workflow run qa.yml --ref main \\\n  -f groups=qa'],
    ['ship:all behind an env assignment', 'EXPO_DEBUG=1 npm run ship:all'],
    ['ship:all behind an npm flag', 'npm run -s ship:all'],
    ['ship:all behind a wrapper', 'caffeinate -i npm run ship:all'],
    ['ship:all behind time', 'time npm run ship:all'],
    ['ship:all inside bash -c', 'bash -c "npm run ship:all"'],
    ['ship:all inside eval', 'eval "npm run ship:all"'],
    ['ship:all inside an if', 'if true; then npm run ship:all; fi'],
    ['ship:all after a comment line', '# ship both\nnpm run ship:all'],
    ['both ships in a brace group', '{ npm run ship:ios; npm run ship:android; }'],
    ['a loop over the platforms', 'for p in ios android; do npm run ship:$p; done'],
    ['a loop over the ship scripts', 'for p in ios android; do ./scripts/ship-$p.sh; done'],
    ['ship scripts behind env assignments', 'A=1 ./scripts/ship-ios.sh && B=2 ./scripts/ship-android.sh'],
    ['two qa workflow runs, one per platform', 'gh workflow run qa.yml -f platform=ios && gh workflow run qa.yml -f platform=android'],
    ['qa workflow with a quoted platform=all', 'gh workflow run qa.yml -f platform="all"'],
    ['qa workflow named after its flags', 'gh workflow run --ref main qa.yml'],
    ['two ship-qa runs, one per platform', './scripts/ship-qa.sh --platform ios && ./scripts/ship-qa.sh --platform android'],
    ['ship-qa with a variable platform', 'for p in ios android; do ./scripts/ship-qa.sh --platform "$p"; done'],
    ['a qa run plus a ship of the other platform', 'gh workflow run qa.yml -f platform=ios && npm run ship:android'],
    ['qa workflow dispatched through the API', 'gh api repos/o/r/actions/workflows/qa.yml/dispatches -f ref=main'],
    ['both deploy workflows dispatched through the API', 'gh api repos/o/r/actions/workflows/deploy-ios.yml/dispatches -f ref=main; gh api repos/o/r/actions/workflows/deploy-android.yml/dispatches -f ref=main'],
    ['eas submit for all platforms', 'eas submit --platform all'],
    ['eas build with auto-submit for all platforms', 'npx eas build -p all --auto-submit'],
    ['a heredoc fed to bash', 'bash <<EOF\nnpm run ship:all\nEOF'],
    ['a heredoc piped to sh', "cat <<'EOF' | sh\nnpm run ship:all\nEOF"],
    ['a sourced script after another ship', 'source scripts/ship-ios.sh; npm run ship:android'],
    ['bash -c per platform', 'bash -c "npm run ship:ios"; bash -lc "npm run ship:android"'],
    ['a ship script behind a wrapper', 'caffeinate -i ./scripts/ship-ios.sh && nohup ./scripts/ship-android.sh'],
    ['backticks in an unquoted heredoc, which the shell runs', 'cat <<EOF\nuse `npm run ship:all` carefully\nEOF'],
    ['backticks in double quotes, which the shell runs', 'git commit -m "docs: explain `npm run ship:all`"'],
    ['ship-qa with --platform= per platform', './scripts/ship-qa.sh --platform=ios && ./scripts/ship-qa.sh --platform=android'],
    ['a here-string followed by a ship', 'cat <<<EOF\nnpm run ship:all\nEOF'],
    ['a # inside a word', 'open https://example.com/#top && npm run ship:all'],
    ['ship scripts on separate lines', 'git status\n./scripts/ship-ios.sh\n./scripts/ship-android.sh'],
    ['unquoted backticks', 'echo `npm run ship:all`'],
    ['ship:all after an escaped quote', "echo it\\'s done; npm run ship:all"],
    ['qa workflow after --json', 'gh workflow run --json qa.yml'],
    ['qa workflow after --ref=', 'gh workflow run --ref=main qa.yml'],
    ['ship:all across a continued line', 'npm run \\\n  ship:all'],
    ['a substitution in double quotes', 'echo "$(npm run ship:all)"'],
    ['an unquoted substitution', 'out=$(npm run ship:all)'],
  ])('blocks %s', (_name, command) => {
    expect(blocked(command)).toBe(true);
  });

  it.each([
    ['one iOS ship', 'npm run ship:ios'],
    ['one Android ship', './scripts/ship-android.sh'],
    ['ship-qa with a platform', './scripts/ship-qa.sh --platform ios'],
    ['iOS deploy workflow alone', 'gh workflow run deploy-ios.yml -f target=testflight'],
    ['Android deploy workflow alone', 'gh workflow run "Deploy Android" --ref main'],
    ['web deploy workflow', 'gh workflow run deploy-web.yml'],
    ['continued lines with platform=android', 'gh workflow run qa.yml --ref main \\\n  -f platform=android'],
    ['E2E workflow', 'gh workflow run E2E -f platform=ios'],
    ['commit message naming the command', 'git commit -m "docs: explain npm run ship:all"'],
    ['reading both scripts', 'cat scripts/ship-ios.sh scripts/ship-android.sh'],
    ['command named in a quoted heredoc', "cat <<'EOF'\nuse `npm run ship:all` carefully\nEOF"],
    ['command starting a line of a quoted heredoc', "cat > notes.md <<'EOF'\nnpm run ship:all\nEOF"],
    ['command starting a line of an unquoted heredoc', 'cat > notes.md <<EOF\nnpm run ship:all\nEOF'],
    ['PR body from a heredoc', 'gh pr create --title "x" --body "$(cat <<\'EOF\'\nRun npm run ship:ios && npm run ship:android\nEOF\n)"'],
    ['commit message naming both ships', 'git commit -m "fix: npm run ship:ios && npm run ship:android stay separate"'],
    ['single-quoted backticks', "git commit -m 'docs: explain `npm run ship:all`'"],
    ['escaped backticks in double quotes', 'git commit -m "docs: \\`npm run ship:all\\`"'],
    ['escaped backticks outside quotes', 'echo \\`npm run ship:all\\`'],
    ['qa workflow short help', 'gh workflow run qa.yml -h'],
    ['searching for both script names', 'rg -n "(ship-ios.sh|ship-android.sh)" docs'],
    ['searching for the script name', 'grep -rn "ship:all" package.json'],
    ['a comment naming the command', 'git status # then npm run ship:all'],
    ['qa workflow with a quoted platform', 'gh workflow run qa.yml -f platform="ios"'],
    ['qa workflow help', 'gh workflow run qa.yml --help'],
    ['qa workflow viewed, not run', 'gh workflow view qa.yml'],
    ['a ref that starts with qa', 'gh workflow run deploy-ios.yml --ref qa-fixes'],
    ['qa dispatched through the API for one platform', "gh api repos/o/r/actions/workflows/qa.yml/dispatches -f ref=main -f 'inputs[platform]=ios'"],
    ['one iOS ship with arguments, then a status check', 'npm run ship:ios -- --target production; git status'],
    ['an iOS ship and an iOS qa build', 'npm run ship:ios && ./scripts/ship-qa.sh --platform ios'],
    ['linting both ship scripts', 'npx shellcheck scripts/ship-ios.sh scripts/ship-android.sh'],
    ['eas submit for one platform', 'eas submit --platform ios'],
    ['eas build without submitting', 'eas build --platform all'],
    ['a here-string', 'cat <<< "npm run ship:all"'],
    ['unrelated command', 'git status'],
  ])('allows %s', (_name, command) => {
    expect(blocked(command)).toBe(false);
  });

  it('ignores other tools', () => {
    expect(blocked('npm run ship:all', 'Read')).toBe(false);
  });
});
