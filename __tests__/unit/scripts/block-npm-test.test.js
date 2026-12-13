/** @jest-environment node */
'use strict';

const { spawnSync } = require('child_process');
const path = require('path');

const HOOK = path.resolve(__dirname, '../../../.claude/hooks/block-npm-test.js');

function blocked(command, toolName = 'Bash') {
  const out = spawnSync('node', [HOOK], {
    input: JSON.stringify({ tool_name: toolName, tool_input: { command } }),
    encoding: 'utf8',
  }).stdout;
  return out.includes('"decision":"block"');
}

describe('block-npm-test', () => {
  it.each([
    ['npm test', 'npm test'],
    ['npm t', 'npm t'],
    ['npm run test', 'npm run test'],
    ['npm test after cd', 'cd /tmp && npm test'],
    ['npm test with jest args', 'npm test -- __tests__/unit/foo.test.ts'],
    ['npm test behind an env assignment', 'CI=true npm test'],
    ['npm test piped', 'npm test | tail -20'],
    ['npm test on a later line', 'git status\nnpm test'],
  ])('blocks %s', (_name, command) => {
    expect(blocked(command)).toBe(true);
  });

  it.each([
    ['test:ci', 'npm run test:ci'],
    ['test:scripts', 'npm run test:scripts'],
    ['test:i18n', 'npm run test:i18n'],
    ['jest directly', 'npx jest --ci --forceExit __tests__/unit/foo.test.ts'],
    ['commit message naming the command', 'git commit -m "docs: say why npm test hangs"'],
    ['searching for the command', 'grep -rn "npm test" docs'],
    ['unrelated command', 'git status'],
  ])('allows %s', (_name, command) => {
    expect(blocked(command)).toBe(false);
  });

  it('ignores other tools', () => {
    expect(blocked('npm test', 'Read')).toBe(false);
  });
});
