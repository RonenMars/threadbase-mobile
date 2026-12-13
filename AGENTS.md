# Threadbase Mobile — agent instructions

The single source of agent guidance for this repo; `CLAUDE.md` only imports it.
Keep it to what an agent gets wrong without being told. Diagnosis lives in [docs/troubleshooting.md](docs/troubleshooting.md), release detail in [docs/deployment.md](docs/deployment.md), agent tooling in [docs/agents/tooling.md](docs/agents/tooling.md).

## Commands

- Run tests with `npm run test:ci`. `npm test` is `jest --watchAll` and never exits.
- One file: `npx jest --ci --forceExit <path>`; one test: add `-t "<name>"`. Hand-rolled `npx jest` always takes `--forceExit`.
- `SessionScreen` suites run alone and serially: `npx jest --ci --runInBand --forceExit --testPathPattern "SessionScreen"`. A failure in a batch counts only once the suite also fails alone.
- `npm run test:e2e` is jest (`__tests__/e2e`). Maestro is `npm run test:e2e:mock`; Playwright web is `npm run test:e2e:web`.
- `__tests__/unit/scripts/` runs under `npm run test:scripts` only, and that run fails if a test leaves the working tree dirty.
- Lint what you touched with `npx eslint --max-warnings=0 <files>`; `npm run lint` is the CI gate.
- Before a PR: `npm run lint`, `npm run typecheck`, `npm run test:ci`, `npm run test:i18n`, `npm run check:native-deps`, `npm run test:scripts`.
- jest stays on 29: `jest-expo` pins it and jest 30 breaks every suite.
- npm scripts must run on Windows `cmd.exe`. Shell logic goes in a Node script under `scripts/`.

## Code rules

- Ask before introducing `any` or `unknown`.
- UI copy lives in `locales/{en,he,ar,ru}`. `i18next/no-literal-string` and `react-native/no-raw-text` are errors. A technical literal gets a named const and `// eslint-disable-next-line i18next/no-literal-string -- <reason>`; a file is never excluded wholesale. Changing a key: the `i18n-key` skill.
- State, props and helpers carry semantic values. The nearest presentation boundary maps them to copy with literal `t('namespace:key')` calls in an exhaustive switch, so every key stays statically visible.
- Conditional text is computed into a const above the JSX, and that const holds the `t()` calls.
- In `app/**` and `components/**` use `marginStart`/`paddingEnd`/`borderStart*`. The `Left`/`Right` forms are lint errors because the app ships RTL locales.
- Icons come from `phosphor-react-native`. Emoji are never UI icons.
- Comment only the non-obvious why.
- A new `components/**/*.tsx` ships with a colocated `*.stories.tsx` in the same commit; the pre-commit hook enforces it. Exemptions go in `scripts/git-hooks/story-exempt.txt` with a reason. See [docs/storybook.md](docs/storybook.md).
- `expo-secure-store` is imported by `services/secure-store.ts` alone; everything else goes through that module so the web build keeps working. See [docs/expo-web-support.md](docs/expo-web-support.md).
- Server contract is degrade, don't break: treat every response as untrusted, map an unknown status to `idle`, render without a missing optional field, and probe capability through `GET /api/info` and `GET /api/config/feature-flags`.
- E2EE never falls back to plaintext. Read [docs/e2ee-client.md](docs/e2ee-client.md) before touching `services/e2ee/`, pairing or the WebSocket auth path.
- Use the domain terms as [GLOSSARY.md](GLOSSARY.md) defines them. A Session is a live process, a Conversation is its transcript, and an external session is shown as "External".
- Before writing copy or docs about relays, hosting or push delivery, read [docs/no-hosted-service.md](docs/no-hosted-service.md).

## Native and builds

- `ios/` and `android/` are committed. `expo prebuild` always takes `--no-clean`; the default wipes both folders.
- After any change to `package.json` or `package-lock.json`, follow the `native-deps` skill.
- A physical iOS device build goes through `npm run dev:device` (`scripts/dev-device.sh`), which supplies the App Groups signing profiles. Simulator builds are unaffected.
- `EXPO_PUBLIC_*` values are inlined from `.env.local` at bundle time; a shell export does nothing.
- The dev client serves a disk-cached bundle. To prove a change reached the device, uninstall and reinstall. See "Measuring the wrong thing" in [docs/troubleshooting.md](docs/troubleshooting.md).
- Shut down any simulator or emulator you booted; leave one that was already running as you found it.

## Shipping

- Ask which platform before any QA, beta or production deploy, and ship one platform per command. A hook blocks commands that ship both.
- `/expo-local-ship` is the default path. `/ship-expo-cloud` runs only when the user types it.
- Commit `app.json` before shipping.

## Git and PRs

- Worktrees live outside the repo root. A new one is unusable until the `worktree-bootstrap` skill has run: a missing or symlinked `node_modules` makes `tsc` and Metro report success on the wrong tree.
- Branch `type/kebab-case-summary`; commit and PR title `type(scope): imperative summary`; base `main`. No AI or tool attribution anywhere.
- `main` is protected by a ruleset: signed commits, linear history, squash merge, branch up to date. Rebase onto `origin/main`, push with `--force-with-lease`, land one PR at a time.
- The `commit-msg` hook appends `[skip-ci]` when a branch touches no CI-significant path. Let the hook write it. A new path that affects the build goes in `scripts/git-hooks/ci-paths.txt` and [docs/ci-significant-paths.md](docs/ci-significant-paths.md) together.
- When a change resolves or advances an issue, close or comment on that issue.

## Architecture

- A thin client: state and authority live on a streamer (repo `tb-streamer`), one per machine. The app renders and drives it.
- Expo Router with typed routes in `app/`. There is no `src/`; `@/*` maps to the repo root.
- Server state is TanStack Query persisted to AsyncStorage (`services/query-client.ts`); device state is Zustand (`stores/`).
- REST goes through `services/api-client.ts` and `services/authed-fetch.ts`. Realtime goes through the singleton `wsManager` in `services/ws-client.ts`.
- Terminal output is rendered by the VT100 emulator in `services/virtual-terminal.ts`.
- Platform differences are file splits (`.web.ts`, `.android.ts`), not runtime branches.
- Styling is NativeWind 5 on Tailwind 4 with a patched `react-native-css`; `postinstall` applies `patches/`.

## Agent skills

### Issue tracker

GitHub issues on `RonenMars/threadbase-mobile` through the `gh` CLI; format and labels are canonical in the `threadbase` umbrella repo. See `docs/agents/issue-tracker.md`.

### Triage labels

The five triage states keep their canonical names (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`) on top of the priority, type and area labels. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `GLOSSARY.md` at the root plus `docs/adr/`. See `docs/agents/domain.md`.
