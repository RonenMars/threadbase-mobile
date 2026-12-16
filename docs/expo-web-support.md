# Expo Web Support

Threadbase Mobile can run as a web app via Expo's `web` platform target, reusing the
same React Native codebase (Expo Router, Zustand stores, components) instead of a
separate web project.

Not to be confused with [Storybook](./storybook.md), which mounts one component at a
time via Vite for isolated dev/design work — no app shell, no stores hydration.

## Prerequisites

`web` must be present in `app.json`'s `expo.platforms` array, and `react-dom`,
`react-native-web`, and `@expo/metro-runtime` must be installed:

```bash
npx expo install react-dom react-native-web @expo/metro-runtime
```

(Both are already done on the `feat/expo-web` branch — this is only needed if
starting from a checkout that predates it.)

## Running locally (dev server, live reload)

```bash
npm run web
```

Equivalent to `npx expo start --web`.

Starts the Metro dev server and opens `http://localhost:8081` in your default
browser (press `w` in the terminal if it doesn't open automatically). Code changes
hot-reload like any other Expo dev session — this is the normal way to work on web
features day to day.

## Running a static production build

Use this to sanity-check a real production bundle rather than the dev server (e.g.
before shipping, or to reproduce a bug that only shows up in the optimized build):

```bash
npx expo export --platform web   # bundles into ./dist
npx serve dist -p 4173           # serves ./dist at http://localhost:4173
```

`npx serve` is a one-off dev dependency install on first run; nothing to configure.

## Smoke tests (Playwright)

A chromium suite in `e2e/web/` runs against the static export and `e2e/mock-server.js`:

```bash
npm run web:export     # bundles into ./dist; the tests read it, so re-run after app changes
npm run test:e2e:web   # starts the mock server (7071) and `expo serve dist` (4173), then runs the tests
```

First run needs `npm run web:e2e:install`.

Options, all Windows-safe (extra Playwright flags go after `--`, e.g. `npm run test:e2e:web -- -g "rejected key"`):

| Script | Does |
|---|---|
| `test:e2e:web:headed` | visible browser window |
| `test:e2e:web:ui` | Playwright UI mode |
| `test:e2e:web:debug` | inspector, step through |
| `test:e2e:web:trace` | trace on for every test |
| `test:e2e:web:repeat` | each test 5 times (flake hunt) |
| `test:e2e:web:report` | open the last HTML report (CI-style runs only) |

Env vars, set in your own shell: `PW_SLOWMO=500` slows each action by that many ms; `CI=1` switches to CI behaviour (retry once, HTML report, no server reuse).

It covers the first screen: the opening question in English and in a Hebrew browser (right to left), both steps with the keyboard alone, and no sideways scroll at 390, 768 and 1440 pixels.
It covers connecting: manual pairing and a reload, a rejected key that saves nothing, and a remembered session link, including one that names another server.
With a seeded server it covers the hub, a conversation, a session, and `/notification-health` leading to Settings.
Tests that need a paired server seed `threadbase_servers` and `threadbase_api_key_srv_smoke` through `storageState`, because `secure-store.web.ts` maps straight to `localStorage`.

Limits:
- `expo serve` has no SPA fallback, so a deep route 404s on a direct load. Tests enter at `/`, or answer the deep route themselves with `dist/index.html` through `page.route`. Chromium can't tell where such a page came from, so a test that then calls the mock server also grants `local-network-access`.
- The mock server speaks no Noise, so only an unpinned server (no `serverPublicKey`) is covered. Sealed pairing is still unverified in a browser.
- QR pairing is covered only as far as opening the scanner: with a fake camera and no `BarcodeDetector`, the decoder wasm must load from this origin and nothing may contact a third party. Actually scanning a code, biometrics, dictation, push, bottom sheets, the terminal and `/board` are not covered.
- CI runs it as the non-required `Web E2E` workflow.

## Hosted build (Vercel)

The same static export is served at https://app.threadbase.sh (and still at https://threadbase.rbv1000.win) from the Vercel project `threadbase-web` (team `ronen-mars-projects`), which is linked to this repo.
Build settings live in `vercel.json`: `npx expo export --platform web` into `dist/`, with every path rewritten to `index.html` so Expo Router deep links survive a reload.
The static web client is publicly accessible without a browser username/password prompt.
While the web app is in beta, `vercel.json` sends `X-Robots-Tag: noindex` on every path so search engines leave it out of results.
`app.threadbase.sh` needs no DNS record of its own: the `threadbase.sh` zone uses Vercel nameservers and its wildcard record already points at Vercel.
`threadbase.rbv1000.win` is an unproxied `A threadbase → 76.76.21.21` record in the Cloudflare `rbv1000.win` zone.
Vercel builds from git, so the gitignored `.env*` files never reach it; any `EXPO_PUBLIC_*` value the hosted bundle needs must be set in the project's environment variables — and it is public, since it is inlined into the bundle.
It is a static client only: the browser still talks directly to the streamers the user runs.

**Vercel's git integration is off** (`git.deploymentEnabled: false` in `vercel.json`).
It used to create a deployment per push on every branch and cancel it through the project's ignored-build step, but a cancelled deployment still counts toward the free plan's 100-deployments-per-day team cap, and hitting it fails every later deploy with `api-deployments-free-per-day`.

**`.github/workflows/deploy-web.yml` deploys it** on a push to `main` that touches code feeding the web bundle (`app/`, `components/`, `services/`, `locales/`, `package.json` and the like; not docs, tests, `e2e/` or other workflows), or from a manual `workflow_dispatch`.
It needs three repository secrets: `VERCEL_TOKEN` (a token from the `ronen-mars-projects` team), `VERCEL_ORG_ID` (the team id, `team_GePIjcctLQDSwgppGj6YmKRM`) and `VERCEL_PROJECT_ID` (`prj_uAIKfB1bEieFX1Mb9DGDknv0vMAi`).

To deploy by hand from a checkout of the commit you want, with the Vercel CLI:

```bash
vercel link --yes --project threadbase-web --scope ronen-mars-projects   # writes .vercel/ and a .env.local; delete the .env.local
vercel deploy --prod --yes --scope ronen-mars-projects
```

Then check that `https://app.threadbase.sh` answers `200` without a `WWW-Authenticate` header.

## Status: early spike, not full parity

`web` was added to `app.json`'s `platforms` array and the app boots and renders —
onboarding was verified end-to-end with zero console errors after the fix below.
Feature parity with iOS/Android has **not** been verified past onboarding.

### First screen

The browser does not run the phone onboarding.
`components/onboarding/OnboardingNavigator.web.tsx` replaces it with two steps: one question, "Do you already run a Threadbase streamer?", then a connect step that takes a pairing link or an address and token, next to what the streamer needs first (an `https` address, `public_url` and `browser_cors`).
"Not yet" opens the setup page on threadbase.sh.
The phone files (`OnboardingNavigator.tsx` and `steps/`) are unchanged.

- **Language** follows the browser on a first visit, and can be changed on either step.
- **A session or conversation link opened before connecting is remembered** in the tab's `sessionStorage` (`lib/return-target.ts`) and opened once after connecting. It is dropped when it names a server that isn't connected.
- **Plain `http` is refused before any request only when the page itself is `https`**, because the browser would block it anyway. A local `http://localhost` build can still use it.
- **QR scanning is not on the first screen.** It stays in Settings, under adding a server.
- **"Restart onboarding" in Settings** opens this screen with a way back.
- **Push and the biometric lock are hidden in Settings**, because a browser has neither here. `/notification-health` leads to Settings.

### Fixed

- **`Alert.alert` is an empty function in react-native-web**, so every alert, and
  every action behind a confirmation button (terminating an external session, for
  one), silently did nothing.

  Fix: `components/alerts/WebAlertHost.web.tsx` replaces `Alert.alert` on web and
  shows each alert, one at a time, in the app's own `CriticalDialog`. Call sites
  keep using `Alert.alert`; native builds are unaffected.

- **`Linking.openSettings` does not exist in react-native-web**, so every "Open
  Settings" / "Manage" permission button threw a TypeError and did nothing.
  Fix: the same module replaces it on web with an alert pointing to the browser's
  site settings, since a page cannot open them itself.

- **`Share.share` rejects when the browser has no Web Share API** (Firefox, Chrome
  on Linux). The conversation export awaited it uncaught, so the button did
  nothing. It now shows a "Could not share" alert.

- **`expo-secure-store` has no web implementation** and threw at runtime on load
  (`TypeError: n.default.getValueWithKeyAsync is not a function`), breaking
  `loadPersistedServers` and anything else touching stored servers/session
  names/drafts/device id.

  Fix: all `expo-secure-store` usage now imports from `services/secure-store.ts`
  instead of the package directly. That module re-exports the native SecureStore
  API; a sibling `services/secure-store.web.ts` (auto-resolved by Metro's platform
  extension convention) provides a `localStorage`-backed shim for web only. Native
  builds are unaffected.

- **`expo-widgets` (Live Activities) is iOS-only** and has no web counterpart —
  there is no browser surface equivalent to the Lock Screen or Dynamic Island.

  Fix: `services/live-activity.ts` is shadowed by `services/live-activity.web.ts`,
  which no-ops the same entry points via Metro's platform-extension resolution, so
  the web bundle never reaches `expo-widgets` or the `widgets/` layouts. Call sites
  need no platform check of their own.

  Android resolves to `services/live-activity.android.ts`, which posts an ongoing
  notification instead. Note it is a *plain* ongoing notification, not the API 36
  promoted status-bar chip: `expo-notifications` exposes `sticky` (Android's
  `setOngoing`) but neither `setRequestPromotedOngoing` nor `setUsesChronometer`,
  so there is no chip and no ticking elapsed time. Elapsed is omitted rather than
  shown frozen. Reaching parity needs those two builder calls exposed upstream or
  a small native module.

- **Encrypted pairing is possible on web.** It used to be refused outright, because
  the only store was `localStorage`. The device static key now lives in IndexedDB as
  a non-extractable WebCrypto X25519 key (`services/e2ee/device-key.web.ts`), and sealed
  sockets carry their ticket as a WebSocket subprotocol
  (`services/e2ee/ticketed-socket.web.ts`). Requirements: a browser with WebCrypto
  X25519 and IndexedDB (checked before pairing), and a streamer that advertises
  `e2ee.wsTicketSubprotocol` on `GET /api/info` (read sealed, right after the exchange,
  before the server is saved). Either missing refuses encrypted pairing with a
  translated message; there is no plaintext fallback. Details and the hosted-build
  trust caveat: [`e2ee-client.md`](./e2ee-client.md) → "Web (browser) clients".
  **Not yet verified in a real browser against a real streamer** — unit tests only.

- **`expo-notifications` has no web implementation** for response listeners /
  cold-start response reads. Calling them threw and blocked the root layout.

  Fix: `app/_layout.tsx` skips `addNotificationResponseReceivedListener` and
  `getLastNotificationResponseAsync` when `Platform.OS === 'web'`. Deep links via
  `Linking.getInitialURL()` still work; push-tap routing remains native-only.

- **React Native Web rejects Yoga's `direction` style prop** (`Invalid style
  property of "direction". Did you mean "writingDirection"?`). RN Web maps
  `writingDirection` to CSS `direction`, which inherits for layout.

  Fix: `lib/rtl.ts` exposes `layoutDirectionStyle()` (and `textDirectionStyle` /
  `DirectionRoot` / call sites use it). Native still gets Yoga `direction`; web
  gets `writingDirection` only.

- **The phone layout stretched edge to edge on desktop screens** (list rows and
  the New session FAB spanned the whole 1440–2560px window).

  Fix: `WebFrame` in `app/_layout.tsx` caps the app at a centered 768px card
  (24px top/bottom gutter, rounded border) on web only (mobile-first: the phone
  layout is the base, wide screens get margins rather than a new layout). Windows
  768px or narrower stay full-bleed; native renders its children unwrapped.

- **Session-list chrome and FAB behaved like a phone on desktop.** The New session
  FAB hid on scroll-down (a touch pattern; a mouse user never scrolls back up to
  find it), and rows read sharp through the Now | Projects tabs because web has no
  Liquid Glass under the fading scrim.

  Fix: `hooks/useHideOnScrollDown.ts` never hides on web, and
  `components/sessions/shared/ChromeBackdrop.tsx` adds a CSS `backdrop-filter`
  blur on web in place of the glass.

### Known unverified blockers

Tracked in [#1705](https://github.com/RonenMars/threadbase-mobile/issues/1705).

These libraries are native-only or partially supported on web and have not been
exercised past the onboarding screen. Expect runtime errors or no-ops until each is
addressed:

| Dependency | Used for | Web status |
|---|---|---|
| `expo-local-authentication` | Face ID / biometric unlock | No web API. The setting is hidden on web |
| `expo-speech-recognition` | Voice-to-text prompt dictation | No/partial web support |
| `expo-camera` | QR code pairing | Partial web support (browser camera permissions differ). Browsers without a native `BarcodeDetector` (Firefox) decode through `barcode-detector`, whose wasm `services/qr-decoder.web.ts` serves from our own origin instead of jsDelivr |
| `expo-notifications` | Push notifications | Listener cold-start gated off on web; browser push / service workers not implemented. The settings are hidden on web |
| `react-native-keyboard-controller` | Keyboard-avoiding input | Mobile-keyboard-specific, likely no-op on web |
| `@gorhom/bottom-sheet` | Modals/sheets throughout the UI | Touch-gesture-first; needs visual/interaction testing on desktop |
| `react-native-draggable-flatlist` | Reorderable lists | Touch-gesture-first; needs testing with mouse input |

### Also unverified

- Layout: safe-area insets, bottom-sheet-driven navigation, and tab bars were
  designed mobile-first and have not been reworked for a wide desktop viewport.
## Connecting to a streamer

Verified 2026-09-13 against a macOS streamer through its Cloudflare tunnel: manual server entry (URL + API key), the session and conversation lists, conversation detail, and the live WebSocket all work from the hosted build.
QR pairing, starting or resuming a session, and the terminal were not exercised.

Verified 2026-12-13 against a throwaway streamer (1.168.1), with the page and the streamer each behind its own Cloudflare tunnel, in Chrome 158.0.8127.109, Firefox 162.0 and Safari 27.2:

- Pasting a pairing link on the first screen shows the streamer's identity code, and confirming it opens the session list.
- The server is saved as encrypted: every REST call after `POST /api/e2ee/open` is sealed and the WebSocket carries only binary frames.
- A reload stays connected.
- A used link, a link with a local `http://` address (refused before any request is sent) and a page missing from `browser_cors` each show their own message.

In Safari the controls were triggered by page script, so typing, pasting and clicking by hand were not exercised there.
Removing the only server from Settings returns to the first screen, checked in Chrome and Firefox.

A browser is a stricter client than the native app, and each of these fails with a generic error rather than a useful one:

- **The streamer must allow the page's origin.** Set `browser_cors` to the origin you open the page from (`https://app.threadbase.sh` or `https://threadbase.rbv1000.win`) in `~/.threadbase/server.yaml` (unquoted — the line is read by regex) and restart; the localhost dev origins are added automatically. Without it every request fails with `TypeError: Failed to fetch`.
- **The streamer must be new enough.** Streamers that do not list `X-Client-Id` in `Access-Control-Allow-Headers` fail every list call with `Failed to fetch`, and ones whose CORS middleware assumed a Node response object refuse the browser's WebSocket upgrade with `500`, which shows as a red server dot and "Disconnected … Showing cached sessions" while REST still works. Both are fixed in tb-streamer's `cors.middleware.ts`; its `docs/troubleshooting.md` → "Browser clients (Expo web)" has the `curl` checks.
- **An `https://` page can only reach `https://` / `wss://` servers.** A LAN URL like `http://192.168.1.5:8766` is blocked as mixed content before it leaves the browser, so the hosted build needs the streamer behind a tunnel or TLS proxy. `npx expo start --web` serves `http://localhost:8081`, which can reach a plain-HTTP streamer.

## Recommended next step

Tracked in [#1705](https://github.com/RonenMars/threadbase-mobile/issues/1705).

Session lists and conversation detail now work in a browser (see above).
Continue with starting and resuming sessions and the terminal, then the native-only blockers listed earlier, fixing them as they surface.
