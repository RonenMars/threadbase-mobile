/** @jest-environment node */
'use strict';

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../../..');
const HOOK = path.join(ROOT, '.claude/hooks/lint-edited-file.js');
// Not a *.test.* name, so the relaxed test overrides in eslint.config.js stay out of it.
const FIXTURE = path.join(__dirname, 'lint-edited-file.fixture.ts');
const JS_FIXTURE = path.join(__dirname, 'lint-edited-file.fixture.js');

function run(filePath) {
  return spawnSync('node', [HOOK], {
    input: JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: filePath } }),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: ROOT },
  }).stdout;
}

describe('lint-edited-file', () => {
  afterEach(() => {
    fs.rmSync(FIXTURE, { force: true });
    fs.rmSync(JS_FIXTURE, { force: true });
  });

  it('reports a finding in the edited file', () => {
    fs.writeFileSync(FIXTURE, 'const unused = 1;\n');
    const out = run(FIXTURE);
    expect(out).toContain('"decision":"block"');
    expect(out).toContain('lint-edited-file.fixture.ts');
    expect(out).toContain('unused');
  }, 60000);

  it('stays silent on a clean file', () => {
    fs.writeFileSync(FIXTURE, 'export const used = 1;\n');
    expect(run(FIXTURE)).toBe('');
  }, 60000);

  // ESLint does lint .js files in this folder, so only the extension check keeps this one quiet.
  it('stays silent on a file that is not TypeScript', () => {
    fs.writeFileSync(JS_FIXTURE, 'const unused = 1;\n');
    expect(run(JS_FIXTURE)).toBe('');
  }, 60000);
});
