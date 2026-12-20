# Threadbase Desktop (Tauri) — phase 1 proof of concept

A thin Tauri 2 shell in `src-tauri/` that packages the same Expo Web export the hosted build serves.
There is no second frontend: the window renders `dist/` from `npm run web:export`.
Tracked by [#1791](https://github.com/RonenMars/threadbase-mobile/issues/1791) under [#1783](https://github.com/RonenMars/threadbase-mobile/issues/1783).

This is an unsigned local POC.
There is no installer, signing, notarization, updater, tray, notification or desktop credential custody, and nothing is distributed.

## Prerequisites (macOS)

| Tool | Version | Notes |
|---|---|---|
| macOS | any version WKWebView-based Tauri 2 supports | record the exact version in the evidence table below |
| Xcode Command Line Tools | current | `xcode-select --install`; supplies clang and the macOS SDK. Full Xcode is not required for an unsigned `.app` |
| Rust | stable, 1.92 or newer | `rustup` from https://rustup.rs; `tauri` 2.13.1 declares `rust-version = 1.92` |
| Node / npm | Node `24.15.0` (`.nvmrc`) | `npm ci` installs the pinned Tauri CLI |

Versions are pinned exactly: `@tauri-apps/cli` `2.13.1` in `package.json`, `tauri` `=2.13.1` and `tauri-build` `=2.8.1` in `src-tauri/Cargo.toml`.
`src-tauri/Cargo.lock` is created by the first Cargo build and is committed with the shell, so later builds resolve the same crate graph.

## Build and launch from a fresh checkout

```bash
npm ci
npm run desktop:build            # runs web:export, then builds the .app
open "src-tauri/target/release/bundle/macos/Threadbase Desktop.app"
```

`desktop:build` bundles only the `.app` target (`bundle.targets: ["app"]`), so no `.dmg` or other installer is produced.
For the evidence pass, build with `npm run desktop:build -- --debug` instead: it still loads the bundled `dist/` (not the dev server) and enables the Web Inspector (right-click → Inspect Element), which is how `location.origin` and network requests are read.
Its output is under `src-tauri/target/debug/bundle/macos/`.

`npm run desktop:dev` starts Metro (`desktop:web-dev`, `expo start --port 8081`) and opens a window against it.
That is a development convenience only: a `tauri dev` window proves nothing about the packaged app.

## Layout

| Path | Purpose |
|---|---|
| `src-tauri/tauri.conf.json` | identity, window, build hooks, bundle |
| `src-tauri/Cargo.toml`, `build.rs`, `src/main.rs` | the Rust shell: `tauri::Builder::default()` with no commands and no plugins |
| `src-tauri/icons/` | generated from `assets/icon.png` with `npx tauri icon assets/icon.png --output src-tauri/icons`, trimmed to the files `tauri.conf.json` lists |
| `src-tauri/target/`, `src-tauri/gen/` | build output and generated schemas, gitignored |

`metro.config.js` puts `src-tauri/` in `resolver.blockList`, so Metro neither resolves nor crawls it.
`src-tauri/` is in `scripts/git-hooks/ci-paths.txt`.

## Identity and version

- Product name `Threadbase Desktop`, window title `Threadbase`.
- Identifier `com.ronenmars.threadbase.desktop`, distinct from the iOS bundle id `com.ronenmars.threadbase`, so the desktop app never shares an app container or keychain scope with an iOS build installed on Apple Silicon.
- `version` points at `../package.json`, so the desktop version follows the repo version; the Cargo crate version (`0.0.0`) is not user-visible.

## Window

One window, labelled `main`, default 1440 × 900 CSS px, centered and resizable.
1440 is `WEB_SPLIT_MIN_WIDTH` in `lib/webModal.ts`, so `WebSplit` docks the session list at the default size.
There is deliberately no `minWidth`: narrowing the window must still reach the 768px framed layout and the full-bleed phone layout.
On a display whose logical width is under 1440, macOS shrinks the window to fit and the split will not show until the window is widened on a larger display.

## Origins

| Mode | Expected origin | Observed |
|---|---|---|
| `tauri dev` | `http://localhost:8081` (`build.devUrl`) | `http://localhost:8081` (`location.href` `http://localhost:8081/onboarding`) |
| Packaged `.app` (release or `--debug`) | `tauri://localhost` | `tauri://localhost` (`location.href` `tauri://localhost/onboarding`; later hub `tauri://localhost/`) |

Record each by evaluating `location.origin` in the Web Inspector of that build, and cross-check with the `Origin` header the server receives.
The packaged origin is what a streamer's `browser_cors` must allow; the dev origin is already in the streamer's development defaults.

## SPA fallback

`vercel.json` rewrites every path to `/index.html` so an Expo Router deep link survives a reload.
The packaged shell gets the same behavior from Tauri's asset resolver with no configuration: for a path that is not a bundled file, `tauri` 2.13.1 (`crates/tauri/src/manager/mod.rs`, `get_asset`) tries `<path>`, then `<path>.html`, then `<path>/index.html`, then `index.html`.
The export is single-page (no `web.output` in `app.json`), so every route lands on `index.html`, exactly as on Vercel.
To verify, open any route in the packaged window and reload it (Cmd+R in a `--debug` build).
`npm run desktop:dev` relies on Metro's own history fallback instead.

## Security posture for phase 1

- **No IPC surface.** The shell registers no commands, no plugins and no capability files, so the webview can invoke nothing native; `withGlobalTauri` is off. There are no remote IPC URLs.
- **Local assets only.** The window loads the bundled `dist/`; the hosted site is never loaded into the shell.
- **No updater, no filesystem or shell permissions, single window.**
- **CSP is not set yet (`security.csp: null`).** The app must reach arbitrary user-run streamers over `http`, `https`, `ws` and `wss`, so a useful policy depends on the transport chosen in [#1784](https://github.com/RonenMars/threadbase-mobile/issues/1784); a restrictive CSP is a later-phase requirement, not something this POC provides.

## Key custody and encrypted pairing (POC-only)

macOS Tauri uses WKWebView, which goes through `services/e2ee/device-key.web.ts`.
WebKit's IndexedDB reads a stored X25519 `CryptoKey` back as `null` (`docs/e2ee-client.md` → "WebKit drops a stored X25519 key"), so a pinned pairing in this shell is expected to fall back to the wrapped-key record, and the app shows the `WrappedKeyWarning`.
**Any encrypted pairing performed in this POC is POC-only.** Wrapped-key IndexedDB custody is not the desktop release path; desktop credential and device-key custody belong to a later phase ([#1785](https://github.com/RonenMars/threadbase-mobile/issues/1785)).
The no-plaintext rules in `docs/e2ee-client.md` apply unchanged: a pinned server never falls back to plaintext and a device identity is never silently replaced.

### macOS WebCrypto master-key prompt

The Connect screen calls `browserNeedsWrappedKey()`, which writes a throwaway X25519 key into IndexedDB.
WKWebView then needs its own login-keychain item, labeled “Threadbase Desktop WebCrypto Master Key” (account `com.apple.WebKit.WebCrypto.master+com.ronenmars.threadbase.desktop`, comment “Used to encrypt WebCrypto keys in persistent storage, such as IndexedDB”).
That item is not a Threadbase login, not the mock token `mock-key-123`, and not a Claude API key.
macOS asks for the user’s Mac login password because the item lives in the login keychain.

- **Always Allow** remembers this exact app binary. After Always Allow on 2026-12-20, quit and reopen of the same release `.app` did not show the dialog again.
- **Allow** unlocks the item for the current session only.
- **Deny** leaves WebKit unable to use the stored WebCrypto keys. The wrapped-key probe catches that failure and reports false. Deny was not tried in the MacBook pass. Mock pairing stores its token in localStorage, so it may still proceed; encrypted pairing is the path that needs those keys.

Both the debug and release `.app`s in this phase are ad-hoc signed, with no Team ID.
The keychain ACL is bound to each build’s code hash, so a rebuild can show the prompt again even after Always Allow.
A later signed and notarized build should keep Always Allow across updates of the same identity.

## Pairing to the mock server (layout check)

The docked list is hidden on `onboarding` and `pair`, and an unpaired app is redirected to onboarding, so the split layout only appears after a pairing.

```bash
node e2e/mock-server.js          # listens on 127.0.0.1:7071 and reflects any Origin
```

In the packaged window, follow the same steps as `startManualPairing` in `e2e/web/smoke.spec.ts`: language step, welcome step, the paste card, URL `127.0.0.1:7071`, token `mock-key-123` (any non-empty token except `wrong-token-000` is accepted), confirm, finish onboarding.
At the default 1440px width the hub should show the session list docked at 400px beside the open screen.
The mock speaks no Noise, so this covers an unpinned server only.

If the request never leaves the webview, the likely causes are mixed-content handling of `http://` from `tauri://localhost` or App Transport Security; record what happened as networking evidence for #1784 rather than adding `Info.plist` exceptions in this phase.

## Real-streamer `GET /api/info` smoke

Use a disposable streamer, not one holding real sessions.

1. On the streamer machine, set `browser_cors: tauri://localhost` (unquoted) in `~/.threadbase/server.yaml` and restart the streamer.
2. In the packaged `--debug` window, pair manually or, from the Web Inspector console:
   ```js
   location.origin
   await fetch('<streamer-url>/api/info', { headers: { Authorization: 'Bearer <api-key>' } })
     .then(async (r) => [r.status, await r.text()])
   ```
3. Record the result below. If the streamer rejects the `tauri://` scheme in `browser_cors`, record that as an input to https://github.com/RonenMars/threadbase-streamer/issues/1480 instead of working around it.

A pinned streamer seals `/api/info`; a bare `fetch` then returns a sealed or refused body, which is expected, so the smoke either uses an unpinned disposable streamer or pairs through the UI.

## Evidence (phase 1)

| Item | Value |
|---|---|
| POC Mac macOS version (`sw_vers`) | macOS 27.2.1 (`26B131`). Toolchain on 2026-12-20: `xcode-select -p` `/Applications/Xcode.app/Contents/Developer`; worktree `rustc`/`cargo` 1.100.1 (machine default `rustc` 1.88.0, below the 1.92 crate floor); Node `v26.15.1` (`.nvmrc` is `24.15.0`); `npm ci` succeeded. `cd ios && bundle exec pod install` moved only path-noise checksums; `scripts/reset-podfile-lock-path-noise.sh` left `ios/Podfile.lock` unchanged. |
| Packaged launch renders onboarding from bundled assets | Yes. `npm run desktop:build -- --debug` produced `src-tauri/target/debug/bundle/macos/Threadbase Desktop.app`, which rendered the language onboarding screen from bundled assets. Console warnings: `expo-notifications` web stubs, Animated `useNativeDriver` fallback, and a non-fatal unhandled rejection `webview:internal_toggle_devtools not allowed`. Cmd+R on `/onboarding` re-rendered “Choose your language.” A later release pass (`npm run desktop:build`, 2026-12-20 evening) produced `src-tauri/target/release/bundle/macos/Threadbase Desktop.app`, which also rendered the language onboarding screen from bundled assets, showed the Threadbase Dock icon with a running indicator, and opened at 1440×866. |
| `tauri dev` origin | `http://localhost:8081`. The first pass could not bind 8081 because that port was already serving Expo; origin was then recorded from `npx tauri dev` against that existing server. On 2026-12-20 evening, with 8081 free, `npm run desktop:dev` started Metro itself (`expo start --port 8081`), `curl http://localhost:8081` returned HTTP 200, and the window opened at 1440×866 on the language screen. Metro logged `Web Bundled … expo-router/entry.js`. A failed inspector toggle printed stacks from `http://localhost:8081/node_modules/expo-router/entry.bundle`. That origin has its own storage, so the window showed onboarding rather than the packaged mock pairing. The release build has no Web Inspector, so this pass did not re-evaluate `location.origin` in a console. |
| Bundled origin | `tauri://localhost` |
| Mock pairing → split layout at default width | Yes. Manual pair to `127.0.0.1:7071` / `mock-key-123`. The first attempt failed with “Could not reach that server” because nothing was listening on 7071; after `node e2e/mock-server.js` started, Retry succeeded and the mock logged `GET /api/info`, `/api/profiles`, `/api/sessions`, and `/api/conversations`. At 1440×866 the hub showed the docked session list beside “Select a session.” Narrowing to 1000px and 500px reached the framed and phone layouts. The release pass repeated the pair in the release `.app`. Opening `storefront · feat/guest-checkout-recovery` filled the right pane and left the list docked. Resize to 1000px, then 500px, then back to 1440×866 restored the split with the session still open. After Cmd+Q and reopen, the release app landed on the hub with the mock sessions, not onboarding. |
| Real streamer `GET /api/info` — origin, result, `browser_cors` / setup | Disposable unpinned streamer on `127.0.0.1:8799` (`HOME`/`THREADBASE_CONFIG_DIR` under `/tmp`, `feature_flags: {"e2ee":false}`, `browser_cors: tauri://localhost`). Packaged Web Inspector `fetch` sent `Origin: tauri://localhost` and received HTTP 200 with `Access-Control-Allow-Origin: tauri://localhost` and JSON including `"version":"1.177.2+source"`. The streamer accepted the `tauri://` origin. Inspector Security labeled the `http://` request “requested insecurely,” but the request was not blocked. |
| Encrypted pairing attempted? | No completed encrypted pairing. The mock pair screen showed the wrapped-key warning (“Weaker key protection in this browser”). The mock is unpinned. Wrapped-key custody remains POC-only. On the release pair screen, macOS asked for the Mac login password to allow WebKit’s “Threadbase Desktop WebCrypto Master Key”; after Always Allow, mock pairing continued. That item is WebKit’s IndexedDB wrapping key, not a Threadbase or mock credential. See “macOS WebCrypto master-key prompt” above. |
| Deep-route SPA reload | Yes. In the `--debug` `.app`, the mock pairing restored and `storefront · feat/guest-checkout-recovery` opened in the right pane. Cmd+R re-rendered that session beside the docked list. The page was not blank and not a 404. |

## MacBook remaining checklist (2026-12-20 evening)

This pass filled the items the first evidence table had left open: a release `.app`, pairing persistence, a clean `desktop:dev` on a free 8081, and Cmd+R on a deep session route.
Already-covered items were not redone: CI on [#1797](https://github.com/RonenMars/threadbase-mobile/pull/1797), the `--debug` origin `tauri://localhost`, the disposable streamer `GET /api/info`, and `pod install` leaving `ios/Podfile.lock` unchanged.

| Check | Result |
|---|---|
| Release `.app` | Pass. `npm run desktop:build` wrote `src-tauri/target/release/bundle/macos/Threadbase Desktop.app`. The app opened from local assets, showed onboarding, and put the Threadbase icon in the Dock. Default window was 1440×866: the configured size is 1440×900, and this display is 1512×982 points, so the height is clamped by the menu bar and Dock. |
| Mock pairing, split, resize, persistence | Pass. Manual pair to `127.0.0.1:7071` / `mock-key-123` reached the hub. On the Connect screen, macOS asked for the login password to allow WebKit’s WebCrypto master key; Always Allow unblocked pairing, and a later reopen of the same release binary did not ask again. At 1440px the session list stayed docked while a session opened in the right pane. Resize to 1000px showed the centered frame, 500px showed the full-bleed phone layout, and 1440px restored the split. Quit and reopen remembered the mock server and landed on the hub. |
| Clean `desktop:dev` | Pass. With 8081 free, `npm run desktop:dev` started Metro itself and the window loaded `http://localhost:8081`. The process was stopped after the check. |
| Deep-route Cmd+R | Pass. In the `--debug` `.app`, Cmd+R on the open session reloaded the session view through the SPA fallback. |

Not in this pass: encrypted pairing against a real streamer, signing, notarization, a `.dmg`, the updater, tray, native notifications, or desktop shortcuts.
The pass processes were stopped afterward.
Packaged-app WebKit storage still holds the mock pairing to `127.0.0.1:7071`.

The scaffold was written on Windows, where the macOS bundle cannot be built: Tauri does not cross-compile a macOS app from Windows.
On that machine `npm run web:export` produced `dist/` with only root-relative local asset references (`/_expo/...`, `/favicon.ico`), the Metro `blockList` entry was checked to match `src-tauri/` and nothing else, `tauri.conf.json` validated against the Tauri 2 config schema, and `cargo build` in `src-tauri/` compiled the shell without warnings (rustc 1.100.1, MSVC 2017 Build Tools), which is where `Cargo.lock` comes from.
None of that is macOS evidence.

## Web-parity blockers

If the packaged app fails on an ungated native-only module, it is a web-parity gap tracked in [#1705](https://github.com/RonenMars/threadbase-mobile/issues/1705), not a Tauri defect; record it here and in that issue's scope.
Known in advance: `hooks/useBiometricLock.ts` imports `expo-local-authentication` with no web gate, and session start/resume and the terminal are unverified on web.
On this Mac the packaged launch reached onboarding, mock pairing, and the hub without failing on that ungated import.
`#1784` networking: `http://127.0.0.1` requests from `tauri://localhost` left WKWebView and succeeded with no `Info.plist` exceptions.
