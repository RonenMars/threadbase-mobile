#!/usr/bin/env node
/* eslint-disable i18next/no-literal-string -- a dev hook, not app copy */
// Claude Code PostToolUse hook: runs ESLint on the .ts/.tsx file that was just
// written or edited and hands any finding back to the agent, so it is fixed in
// the same turn instead of surfacing at `npm run lint`.
//
// Silent when the file is not .ts/.tsx, sits outside this checkout, or the
// checkout has no node_modules (a worktree before `worktree-bootstrap` ran).
// An ESLint crash (exit 2) is silent too: the hook reports findings, it does
// not gate the edit.

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

let input = '';
process.stdin.on('data', d => (input += d));
process.stdin.on('end', () => {
  try {
    const data = JSON.parse(input);
    const file = (data.tool_input && data.tool_input.file_path) || '';
    const root = process.env.CLAUDE_PROJECT_DIR || process.cwd();
    const eslint = path.join(root, 'node_modules', 'eslint', 'bin', 'eslint.js');
    const rel = path.relative(root, file);
    if (!/\.tsx?$/.test(file) || rel.startsWith('..') || path.isAbsolute(rel) || !fs.existsSync(eslint)) return;

    const run = spawnSync(process.execPath, [eslint, '--max-warnings=0', '--no-warn-ignored', rel], {
      cwd: root,
      encoding: 'utf8',
    });
    if (run.status === 1) {
      process.stdout.write(JSON.stringify({
        decision: 'block',
        reason: `ESLint findings in ${rel}:\n${(run.stdout || '').trim().slice(0, 4000)}`,
      }));
    }
  } catch (e) {}
});
