#!/usr/bin/env node
/* eslint-disable i18next/no-literal-string -- shell words for a dev hook, not app copy */
// Claude Code PreToolUse hook: blocks a Bash command that would ship iOS and
// Android together. AGENTS.md says to ask which platform before any deploy,
// but every `cc` launch skips permission prompts, so nothing else would stop it.
//
// The command is split into simple commands the way a shell would (quotes,
// comments, heredocs, `$(...)` and backticks), each one is mapped to the
// platforms it ships, and the call is blocked when the union holds both:
//   - `npm|pnpm|yarn|bun [run] ship:ios|android|all`
//   - `scripts/ship-ios.sh`, `ship-android.sh`, `ship-qa.sh --platform <x>`
//   - `gh workflow run` (or `gh api .../dispatches`) for Deploy iOS, Deploy
//     Android and QA; QA without `platform=ios|android` defaults to both
//   - `eas submit` / `eas build --auto-submit` with `--platform all`
// A platform that is a variable (`ship:$p`) counts as both. `ship-qa.sh`
// without --platform is not matched: it exits 2 by itself.
//
// Quoted text is data, so a commit message or a search pattern that names a
// command passes. Text the shell runs is a command: `bash -c`, `eval`, a
// heredoc fed to a shell, and substitutions inside double quotes or an
// unquoted heredoc.
//
// ponytail: a lexer, not a shell. Not caught: a separate Bash call per
// platform, a string piped into a shell (`echo "..." | bash`), a ship script
// behind a wrapper outside LEADERS or a wrapper flag that takes a value
// (`nice -n 10`), a workflow named by numeric id. A `"` inside `"$(...)"` ends
// the string early, which errs toward blocking. Upgrade path: a real shell
// parser, if these start to matter.

const BOTH = ['ios', 'android'];
const RUNNERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const SHELLS = new Set(['bash', 'sh', 'zsh', 'source', '.']);
// words that can precede the command they run
const LEADERS = new Set([
  'then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', '{',
  'time', 'caffeinate', 'nohup', 'env', 'command', 'exec', 'sudo', 'nice',
]);

const platforms = x => (x === 'ios' || x === 'android' ? [x] : x === 'all' || x.includes('$') ? BOTH : []);

function flagValue(words, names) {
  for (let i = 0; i < words.length; i++) {
    if (names.includes(words[i])) return words[i + 1] || '';
    const name = names.find(n => words[i].startsWith(`${n}=`));
    if (name) return words[i].slice(name.length + 1);
  }
  return '';
}

// the commands inside backticks and `$(...)`
function substitutions(text) {
  const out = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') {
      i++;
    } else if (text[i] === '`') {
      const end = text.indexOf('`', i + 1);
      const j = end === -1 ? text.length : end;
      out.push(text.slice(i + 1, j));
      i = j;
    } else if (text[i] === '$' && text[i + 1] === '(') {
      let depth = 1;
      let j = i + 2;
      for (; j < text.length && depth; j++) depth += text[j] === '(' ? 1 : text[j] === ')' ? -1 : 0;
      out.push(text.slice(i + 2, depth ? j : j - 1));
      i = j - 1;
    }
  }
  return out;
}

// Drops heredoc bodies, which are data, and keeps what the shell would run:
// the whole body when it feeds a shell, the substitutions when the delimiter
// is unquoted. A heredoc with no terminator line is left alone.
function stripHeredocs(text) {
  const lines = text.split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    out.push(line);
    const m = /(?<!<)<<-?\s*(['"]?)(\w+)\1/.exec(line);
    if (!m) continue;
    const end = lines.findIndex((l, j) => j > i && l.trim() === m[2]);
    if (end === -1) continue;
    const body = lines.slice(i + 1, end);
    const feedsShell =
      /(?:^|[;&|(])\s*(?:bash|sh|zsh)\b[^;&|]*$/.test(line.slice(0, m.index)) ||
      /\|\s*(?:bash|sh|zsh)\b/.test(line.slice(m.index));
    if (feedsShell) out.push(...body);
    else if (!m[1]) out.push(...substitutions(body.join('\n')));
    i = end;
  }
  return out.join('\n');
}

// Splits shell text into simple commands, each a list of dequoted words.
function commands(text) {
  const out = [];
  let words = [];
  let word = null;
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endCommand = () => {
    endWord();
    if (words.length) out.push(words);
    words = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'") {
      const end = text.indexOf("'", i + 1);
      const j = end === -1 ? text.length : end;
      word = (word || '') + text.slice(i + 1, j);
      i = j;
    } else if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      const inner = text.slice(i + 1, j);
      word = (word || '') + inner;
      for (const sub of substitutions(inner)) out.push(...commands(sub));
      i = j;
    } else if (c === '\\') {
      word = (word || '') + (text[i + 1] || '');
      i++;
    } else if (c === '#' && word === null) {
      const end = text.indexOf('\n', i);
      i = end === -1 ? text.length : end - 1;
    } else if (c === '\n' || ';&|()`'.includes(c)) {
      endCommand();
    } else if (/\s/.test(c)) {
      endWord();
    } else {
      word = (word || '') + c;
    }
  }
  endCommand();
  return out;
}

function workflowShips(name, fields) {
  if (/^deploy[- ]ios\b/i.test(name)) return ['ios'];
  if (/^deploy[- ]android\b/i.test(name)) return ['android'];
  if (!/^qa\b/i.test(name)) return [];
  const field = fields.map(f => /^(?:inputs\[)?platform\]?=(.*)$/.exec(f)).find(Boolean);
  return field ? platforms(field[1]) : BOTH; // the workflow's platform input defaults to `all`
}

function scriptShips(path, args) {
  const m = /(?:^|\/)ship-([^/]+)\.sh$/.exec(path);
  if (!m) return [];
  return platforms(m[1] === 'qa' ? flagValue(args, ['--platform']) : m[1]);
}

// the platforms one simple command ships
function ships(words) {
  const found = [];

  words.forEach((word, i) => {
    if (!RUNNERS.has(word)) return;
    const script = words.slice(i + 1).find(w => w !== 'run' && !w.startsWith('-')) || '';
    if (script.startsWith('ship:')) found.push(...platforms(script.slice(5)));
  });

  const gh = words.indexOf('gh');
  if (gh !== -1 && words[gh + 1] === 'workflow' && words[gh + 2] === 'run') {
    const args = words.slice(gh + 3);
    let name = '';
    for (let i = 0; i < args.length && !name; i++) {
      if (!args[i].startsWith('-')) name = args[i];
      else if (args[i] !== '--json' && !args[i].includes('=')) i++; // the flag's value
    }
    if (!args.includes('--help') && !args.includes('-h')) found.push(...workflowShips(name, args));
  }
  if (gh !== -1 && words[gh + 1] === 'api') {
    const dispatch = words.map(w => /workflows\/([^/]+)\/dispatches/.exec(w)).find(Boolean);
    if (dispatch) found.push(...workflowShips(dispatch[1], words));
  }

  const eas = words.indexOf('eas');
  if (eas !== -1 && (words[eas + 1] === 'submit' || words.includes('--auto-submit'))) {
    found.push(...platforms(flagValue(words, ['--platform', '-p'])));
  }

  let i = 0;
  while (i < words.length && (LEADERS.has(words[i]) || /^\w+=/.test(words[i]) || (i > 0 && words[i].startsWith('-')))) i++;
  const head = words[i] || '';
  const rest = words.slice(i + 1);
  if (head === 'eval') {
    found.push(...shipped(rest.join(' ')));
  } else if (SHELLS.has(head)) {
    const j = rest.findIndex(w => !w.startsWith('-'));
    const target = j === -1 ? '' : rest[j];
    const inline = rest.slice(0, Math.max(j, 0)).some(flag => /^-\w*c/.test(flag));
    found.push(...(inline ? shipped(target) : scriptShips(target, rest)));
  } else {
    found.push(...scriptShips(head, rest));
  }
  return found;
}

function shipped(text) {
  // join `\`-continued lines so `gh workflow run ... \ -f platform=ios` is one command
  return commands(stripHeredocs(text.replace(/\\\n/g, ' '))).flatMap(ships);
}

let input = '';
process.stdin.on('data', d => (input += d));
process.stdin.on('end', () => {
  try {
    const data = JSON.parse(input);
    if (data.tool_name !== 'Bash') return;
    const found = shipped((data.tool_input && data.tool_input.command) || '');
    if (found.includes('ios') && found.includes('android')) {
      process.stdout.write(JSON.stringify({
        decision: 'block',
        reason: 'BLOCKED: this ships iOS and Android together. Ask the user which platform(s) to deploy, then run one platform per command (ship:ios, ship:android, `gh workflow run deploy-ios.yml|deploy-android.yml`, or `gh workflow run qa.yml -f platform=ios|android`).',
      }));
    }
  } catch {}
});
