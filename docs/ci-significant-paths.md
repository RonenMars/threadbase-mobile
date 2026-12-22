# CI-Significant Paths

The canonical list of folders and files that affect **app functionality**, **tests**, or **CI**.

Used by the `commit-msg` git hook (`scripts/git-hooks/commit-msg`): when **nothing on
the branch** touches these paths, the hook appends the bracketed skip tag to the commit
title and body. The CI gate (`.github/workflows/test.yml`) greps for that tag and skips
the heavy jobs (typecheck / unit / integration / lint), reporting the required checks
green in seconds. The gate only searches the commit **subject** and the PR **title** —
never the commit body or the PR body — because the tag is a title-line marker, and
searching either body would make a PR that merely quotes or discusses the tag skip its
own suite. The hook still also appends the tag as a trailing body line, but that body
copy is now belt-and-braces only — the gate never reads it, and the subject is what
actually trips the skip.

CI runs: `tsc --noEmit` (all `.ts`/`.tsx`), jest (`test:unit` / `test:integration` /
`test:scripts`), `eslint "**/*.{ts,tsx}"`. Deploy ships via `scripts/`.

The machine-readable source of truth is **`scripts/git-hooks/ci-paths.txt`** — one
glob/prefix per line. Edit that file to change what counts; this doc explains it.

## Two rules the classifier follows

**The tag is a property of the branch, not of one commit.** The hook classifies the
union of what the commit stages and everything the branch already changed since it
forked from `origin/main`. It has to: on a `pull_request` run the gate reads the PR
*title*, and `gh pr create` defaults that title to the commit subject — so a tag one
commit earns silently becomes a property of the whole PR. Classifying the staged set
alone also broke under `git commit --amend`, where `git diff --cached` compares the
index against the commit being amended, so amending a doc file onto a commit that also
touched `lib/` and `app/` produced a doc-only file list and tagged real code.

**The two failure modes are not symmetric, so the classifier fails toward RUNNING.** A
wrong tag puts unverified code on `main`; a missing tag wastes one CI run. Every
uncertain case therefore leaves the message untagged — no reachable `origin/main`, no
`HEAD`, a failed diff. Regression tests for both rules are in
`__tests__/unit/scripts/commit-msg-hook.test.js`.

## Affects functionality / tests / CI

### Requested base list

- `app/` — app entry + routing; imports all feature screens
- `.github/` — CI/CD workflows + composite actions (defines every CI job)
- `app.json` — Expo config (version, build number, plugins, native config, icon paths)
- `app.config.js` — dynamic Expo config (forwards Sentry org/project from env into the plugin)
- `android/` — native Android project (tracked; input to `ship-android.sh`)
- `ios/` — native iOS project (tracked; input to `ship-ios.sh`)
- `e2e/` — Maestro flows + mock servers (weekly CI e2e job) and the Playwright web smoke suite in `e2e/web/` (`Web E2E` workflow, non-required)
- `package.json` / `package-lock.json` — deps + npm scripts; reproducible builds

### Found by scan — also affects functionality / tests / CI

Source dirs (consumed at runtime or by tests):

- `components/` — UI components
- `hooks/` — React hooks
- `services/` — API clients, WebSocket manager
- `stores/` — Zustand state
- `constants/` — theme/colors/UI constants
- `contexts/` — React context providers
- `types/` — TS API type defs
- `lib/` — utility libraries
- `utils/` — shared utilities
- `locales/` — i18n JSON, imported at runtime
- `plugins/` — Expo config plugins
- `assets/` — icons referenced by `app.json`
- `widgets/` — Live Activity layouts compiled into the iOS widget extension
- `modules/` — local Expo native modules, autolinked into the iOS/Android builds and imported by `services/`

Tests + test infra:

- `__tests__/` — jest unit/integration suites (run in CI)
- `design/figma-plugin/` — the Figma plugin and its bridge relay, covered by `__tests__/unit/scripts/figma-plugin.test.js`; the relay's token check has to keep being exercised
- `__mocks__/` — jest mocks
- `test-utils/` — shared test helpers

Build / lint / type config (any change can flip CI):

- `tsconfig.json` — TS compile config (strict, path aliases, includes)
- `babel.config.js` — Babel transpilation (test + prod)
- `metro.config.js` — Metro bundler (NativeWind, polyfills)
- `jest.setup.js` — global jest mocks + setup
- `jest.config.js` — app Jest config (Jest 30)
- `jest.config.scripts.js` — config for `test:scripts`
- `eslint.config.js` — lint config (CI `lint` job)
- `tailwind.config.js` — NativeWind content paths
- `react-native.config.js` — RN autolinking fix
- `global.css` — Tailwind global import
- `nativewind-env.d.ts` — NativeWind type decls
- `postcss.config.mjs` — Tailwind v4 PostCSS plugin (NativeWind v5)

Storybook (laptop Vite catalog):

- `.storybook/` — Storybook config (`main.ts`, `preview.tsx`); `*.stories.tsx` files
  live next to their component under `components/`, already covered above

Native / deploy pipeline:

- `scripts/` — build/deploy/signing/version scripts (deploy workflow)
- `fastlane/` — iOS TestFlight lanes (invoked by `ship-ios.sh`)
- `eas.json` — EAS build config
- `Gemfile` — Ruby deps for Fastlane + CocoaPods
- `patches/` — patch-package fixes applied to node_modules on install (e.g. iOS build fixes for vendored native/Swift sources); a patch can go stale or start/stop applying without any package.json change

Desktop:

- `src-tauri/` — the Tauri 2 desktop shell (`tauri.conf.json`, `Cargo.toml`, `Cargo.lock`, icons, Rust entry point) that packages the Expo Web export; see [`desktop-tauri.md`](./desktop-tauri.md). Its `target/` and `gen/` outputs are gitignored

## Does NOT affect (excluded from the trigger list)

- Docs / notes: `docs/`, `README.md`, `DESIGN.md`, `CLAUDE.md`, `AGENTS.md`,
  `TESTFLIGHT.md`, `DEPLOYMENT-SUMMARY.md`, `LICENSE`, `onboarding/` (design docs)
- Build artifacts / binaries: `build/`, `*.ipa`, `*.dSYM.zip`, `ThreadbaseMobile.zip`,
  `crash-log.txt`, `d.crash`
- Local state / caches (mostly gitignored): `node_modules/`, `.expo/`, `logs/`,
  `.claude/`, `.agents/`, `.codex/`, `.serena/`, `.remember/`, `.scratch/`,
  `.worktrees/`, `.playwright-mcp/`, `vendor/`, `.bundle/`, `progress/`,
  `.threadbase-uploads/`, `testflight_feedback_tmp/`, `design/` (prototyping only)

### Gitignored — can never be staged, so deliberately omitted

These the scan flagged as "affects," but `.gitignore` keeps them out of every commit,
so a commit-msg hook never sees them: `.env`, `.env.prod`, `.env.signing`,
`.env.signing.android`, `.mcp.json`, `Gemfile.lock`, `expo-env.d.ts`. Template/meta
files that are committed but inert: `.env.example`, `.mcp.example.json`, `.nvmrc`,
`.gitignore`, `.github/dependabot.yml` are left out of the trigger list because a
change to them alone does not change app behavior, tests, or CI execution.
