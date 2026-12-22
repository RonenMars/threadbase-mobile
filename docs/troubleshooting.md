# Troubleshooting Guide

Collected from fixed bugs, incidents, and session notes. Each section describes a symptom, its root cause, and the fix. Use this before digging into source.

---

## Encryption (E2EE)

Client-side notes and the invariants: [e2ee-client.md](e2ee-client.md).

### "Pairing failed — this server offered an encrypted pairing and then did not finish it"

**Symptom:** Scanning a QR for a server reached over a public hostname fails with that message. The same server pairs fine over the LAN.

**Cause:** Something between the app and the streamer answered instead of the streamer. The usual culprit is a Cloudflare Access application on that hostname: a sealed request carries no `Authorization` header by design, so Access refuses it at the edge and returns an HTML login redirect where Noise message 2 belongs. Confirmed on hardware 2026-09-02 — the streamer logged no `POST /api/pair/exchange` at all, because the request never arrived.

**The app is behaving correctly here.** It refuses to complete the pairing rather than continue in plaintext. The message is honest about the symptom but blames the server, so it is easy to waste an afternoon regenerating pairing codes.

**Fix (server side):** remove Access from the hostname devices use, or bypass the paths they call. A Cloudflare **service token** is not currently an option — this client has no `CF-Access-Client-*` support. Streamer builds after v1.73.0 detect the gate at boot and log `access.gate_detected`; older ones say nothing, so on those the only signal is this pairing failure.

---

### A server shows "unreachable / Retry", or "The server is busy; retrying shortly", and never recovers

**Symptom:** One server sits disconnected forever. The banner suggests a network problem; the server-detail sheet may say the server is busy. Other servers are fine.

**Cause:** Usually a permanent refusal being retried. Open the **Servers Status** sheet and read the per-server line — `This device is not paired for encryption` means the device was revoked or its pairing no longer matches that server, which no amount of retrying fixes. The "busy" text is the 429 the server started returning *because* of those retries, mapped to a retryable code (see [e2ee-client.md](e2ee-client.md#a-permanent-refusal-can-launder-itself-into-a-retryable-one)).

**Fix:** delete that server entry and pair again. If the server was rebuilt or the device revoked, re-pairing is the only path.

---

### An encrypted server connects, then drops and reconnects every ~45 seconds

**Symptom:** Steady reconnects with nobody touching the phone; on a busy server it can end in 429s and a "busy" banner.

**Cause:** `WS_SILENCE_TIMEOUT_MS` (45 s) in `hooks/useTerminalStream.ts` force-reconnects when no WS traffic arrives, and cannot distinguish a dead socket from an idle session. Each redial now costs a full Noise handshake against the server's five-opens-per-device-per-minute limit — about 3.1 opens per minute at idle, measured.

**Workaround:** none client-side today; it is a known defect rather than a misconfiguration. Do not raise the server's limit to hide it.

---

### A session shows "A prompt is waiting for an answer" and nothing can be sent

**Symptom:** Both the chat composer and the **Terminal** view refuse to send. The prompt card may say "That question isn't open anymore".

**Cause:** The pending-prompt guard applies to every input path, so a prompt the agent will never resolve — an unauthenticated CLI's login selector, for instance — leaves the session completely uninteractive from the phone. Not E2EE-specific.

**Workaround:** answer or dismiss the prompt if the card still offers it; otherwise cancel the session and start a new one. The first message of a *new* session travels in `POST /api/sessions/start`, before any prompt exists, so it always gets through.

---

## Paired servers and credentials

### I reinstalled the app and my paired servers are still there (iOS), or how to clear them

**Where it is stored.**
The paired-server list is one JSON entry, key `threadbase_servers`, written through `services/secure-store.ts` to `expo-secure-store` (`stores/servers.ts:19`, `:183-184`).
It holds each server's id, URL, label, colour, device id, capabilities, public key and encryption-pin flag, and no secrets.
The secrets are separate secure-store entries: `threadbase_api_key_<serverId>`, `threadbase_device_token_<serverId>` (`stores/servers.ts:25-31`) and, for an encrypted pairing, `threadbase_e2ee_device_key_<serverId>` (`services/e2ee/device-key.ts`).
Nothing in the list lives in AsyncStorage any more.
`loadPersistedServers` reads secure store first and only migrates an old AsyncStorage copy into it (`stores/servers.ts:633-640`).
On native, secure store is the iOS Keychain or the Android Keystore-backed `SecureStore` preferences file.
On web it is `localStorage` (`services/secure-store.web.ts`), cleared with the browser's site data.

**iOS: it survives uninstall and reinstall.**
`expo-secure-store` has no uninstall hook and this app never clears the Keychain on a fresh install, so the entries above are still there after the app is deleted and installed again with the same bundle id and signing team.
The app's own comments say so (`stores/servers.ts:183`, `:633`).
On the simulator, `xcrun simctl uninstall` kept the pairing and only `xcrun simctl erase` produced a zero-server start (recorded 2026-08-11 in [`docs/followups/RELEASE-READINESS-2026-08-10.md`](https://github.com/RonenMars/threadbase-mobile/blob/68ce2929/docs/followups/RELEASE-READINESS-2026-08-10.md)).
Not verified by this doc on a physical device.
Everything else the app keeps in AsyncStorage (settings, favourites, cached queries) is removed with the app.
Session names and unsent drafts are also secure-store entries (`stores/sessionNames.ts:4`, `stores/drafts.ts:4`) and survive the same way.
The device static key is written with `WHEN_UNLOCKED_THIS_DEVICE_ONLY` (`services/e2ee/device-key.ts:83`), which the library documents as not migrating to a new device from a backup; it still survives an uninstall on the same device.
The other entries use the library default class, which the library docs imply can migrate to a new device with a backup restore (not verified).

**Android: the entry is not expected to survive.**
Android keeps the entries in the app-private `SecureStore` SharedPreferences file, encrypted with a Keystore key (`expo-secure-store` 57.0.1, `SecureStoreModule.kt`: `SHARED_PREFERENCES_NAME = "SecureStore"`).
The app's manifest points `fullBackupContent` and `dataExtractionRules` at the library's `secure_store_backup_rules` and `secure_store_data_extraction_rules` (`android/app/src/main/AndroidManifest.xml:25`).
Both exclude `sharedpref/SecureStore` from cloud backup and device transfer, so a restore does not bring the list back.
Android deletes an app's private data on uninstall, so a reinstall starts with no servers.
That last step is platform behaviour, not something this repo tests, and it is not verified on a device.
That device check is still open, tracked in [#601](https://github.com/RonenMars/threadbase-mobile/issues/601).

**How to clear it.**
Do it before you uninstall, because uninstalling does not delete these entries on iOS and the app is the only normal way to delete them.

1. Open Settings, then the Servers section, and use the delete (trash) control on a server card.
   The same action is in the servers status modal: open a server's menu and choose "Delete".
   A server that fails its encrypted-connection check also offers "Forget" on its banner.
2. Confirm "Remove".
   This deletes that server's API key, device token and device static key, and rewrites the list without it (`stores/servers.ts:351-366`).
   It also asks the streamer to drop this device's push token first, and carries on if the streamer is unreachable (`services/server-removal.ts`).
3. Repeat for every server.
   Removing the last one returns to onboarding.
4. Uninstall the app.

If the app is already uninstalled, reinstall it, remove each server as above, then uninstall again.
On a simulator, `xcrun simctl erase <SIM_UDID>` wipes the Keychain with everything else.

**What removal does not do.**
Editing a server's URL or API key also drops its device token and device static key (`stores/servers.ts:561-580`), but a label-only edit keeps them.
There is no single "reset everything" control in the app.
Removal is local plus the push-token request: this code path does not delete the device's registration on the streamer.
To revoke this phone as well, do it from Settings, "Paired devices" (`app/paired-devices.tsx`) before you remove the server, because that screen works from the servers still in the list.
The `threadbase_servers` entry itself stays in secure store, rewritten with an empty list, until the app is uninstalled.

---

## Terminal output / session display

### SSH passphrase prompt appears mid-conversation in the terminal view

**When:** A Claude Code session is started (via `POST /api/sessions/start`) on a Mac where the SSH agent is not running or the key is not loaded. The terminal output in the mobile app shows `Enter passphrase for key '/Users/<you>/.ssh/id_ed25519':` interspersed between conversation lines — visible as raw text in the streaming terminal view.

**What it looks like (mobile):** The session shows `Running · X prompts` but the terminal output contains a passphrase prompt mid-stream, e.g.:

```
Enter passphrase for key '/Users/ronenmars/.ssh/id_ed25519':
  Sonnet 4.6 | ~/Desktop/dev/ai-tools/tb-mobile  fix/ship-branch-sync-check ...
```

**Cause:** The SSH agent (`ssh-agent`) is not running or `SSH_AUTH_SOCK` is not set in the environment inherited by the PTY. When Claude Code (or git inside it) tries to authenticate over SSH, it falls through to directly prompting for the key passphrase. This prompt goes to stdout/stderr of the PTY, which tb-streamer captures and streams to the mobile client verbatim — there is no filtering for interactive passphrase prompts.

The underlying cause is usually one of:
- `~/.ssh/config` has `IdentityAgent` pointing to a stale external agent socket that no longer exists.
- The native macOS SSH agent is running (`com.openssh.ssh-agent` via launchd) but `SSH_AUTH_SOCK` is not exported in the shell, so `ssh-add` and PTY-spawned processes can't find it.
- The key exists but was never added to the keychain — so the agent restarts empty on every reboot.

**Fix (one-time, persists across restarts):**

1. Update `~/.ssh/config` to use the native macOS keychain:

```
Host *
  UseKeychain yes
  AddKeysToAgent yes
  IdentityFile ~/.ssh/id_ed25519
```

2. Start the agent and store the passphrase in Keychain:

```sh
eval "$(ssh-agent -s)"
ssh-add --apple-use-keychain ~/.ssh/id_ed25519
```

Enter the passphrase once — it is stored in macOS Keychain and never prompted again.

3. To ensure the agent starts automatically in every new shell, add to `~/.zshrc` (or the appropriate shell config):

```sh
if ! ssh-add -l &>/dev/null; then
  eval "$(ssh-agent -s)" &>/dev/null
fi
```

**Why this appears in the mobile app:** tb-streamer streams raw PTY output to the mobile client without filtering for interactive prompts. The passphrase request is just another line of terminal output. Once the SSH setup is fixed, it won't appear again — there is no mobile-side workaround.

**Related fix in tb-streamer:** see "SSH passphrase prompt leaks into streamed terminal output" in the tb-streamer troubleshooting guide.

---

## Running on a physical device

### `NativeModule.X is null` on a physical Android device (e.g. `RNCNetInfo is null`)

**When:** After adding or upgrading a *native* dependency, you restart Metro and reload the JS on the phone, but the app throws `NativeModule.RNCNetInfo is null` (or similar for any native module).

**Cause:** Native/JS version mismatch. The phone's installed APK predates the native module, while the fresh JS bundle (served over LAN or the `metro.rbv1000.win` tunnel) calls into it. The tunnel and Cloudflare only serve the JS bundle — never the native APK — so this is **not** a Metro or Cloudflare cache issue.

**Fix:** Rebuild the APK and reinstall it on the device (`npx expo run:android`), not clearing a bundle cache. Full walkthrough, plus HyperOS install gotchas, wireless adb, and log-watching: **[dev-on-physical-device-android.md](dev-on-physical-device-android.md)**. For iOS see **[dev-on-physical-device-ios.md](dev-on-physical-device-ios.md)**.

---

### `Cannot find native module 'ExpoDevice'` + `RNGestureHandlerModule.installUIRuntimeBindings is not a function` on iOS

**When:** On a dev build (Metro), opening the session screen logs `Cannot find native module 'ExpoDevice'` and repeated `RNGestureHandlerModule.installUIRuntimeBindings` / `setGestureHandlerConfig` → `undefined is not a function` (from `react-native-gesture-handler/src/v3/…`). Gestures and animations behave oddly and the screen may load slowly.

**Cause:** The same native/JS skew as the Android case above — the iOS dev-client binary running on the simulator/device predates native modules the fresh JS bundle expects (`expo-device`, and the gesture-handler v3 / Reanimated-4 worklets UI-runtime bindings). `package.json`, `node_modules`, and `ios/Podfile.lock` are all internally consistent; only the *installed binary* is stale. The `installUIRuntimeBindings`/`setGestureHandlerConfig` errors are caught by React Native's microtask shim (logged, not fatal) — they do **not** block the JS thread.

**Fix:** Rebuild and reinstall the iOS dev client (`npx expo run:ios`) — a JS reload is not enough, and this is not a Metro/Watchman cache issue. See **[dev-on-physical-device-ios.md](dev-on-physical-device-ios.md)**.

---

### `Provisioning Profile "iOS Team Provisioning Profile" does not support the App Groups capability`

**When:** any on-device build fails during "Planning build" with six errors — the app and `ExpoWidgetsTarget` both rejecting `group.com.ronenmars.threadbase` — and `xcodebuild` exits 65. Release builds and TestFlight ships are unaffected.

**Cause:** Xcode's *automatic* signing generates a profile named "iOS Team Provisioning Profile" that does not carry App Groups, and both targets require it. Enabling the capability on the App ID is not enough: automatic signing regenerates its own profile every build and ignores hand-made ones, so the fix has to be manual signing with an explicit profile per target.

That in turn cannot be expressed on the `xcodebuild` command line, because command-line build settings apply to *every* target at once while the app and the widget need different profiles. The project therefore maps them per target via `IOS_PROVISION_PROFILE_UUID` / `IOS_WIDGET_PROVISION_PROFILE_UUID` (`plugins/withLiveActivityTarget.js`), for Debug as well as Release.

**Every device path must go through `scripts/dev-device.sh`.** A bare `npx expo run:ios --device` uses automatic signing and fails this way by construction. `npm run dev:tunnel:native` used to call `expo run:ios` itself and so failed identically while looking like a tunnel problem; it now delegates to `dev-device.sh`, and `dev:tunnel:native:reset` inherits that. If a new entry point ever builds to a device, it delegates too — the discovery below is not worth a second copy.

**Fix:** you need one development provisioning profile per target, each granting what that target's entitlements file declares and including your device. `scripts/dev-device.sh` then discovers them automatically through `scripts/select-dev-profile.py` and feeds them to the build through `XCODE_XCCONFIG_FILE`. No per-machine configuration. The selector scans both `~/Library/MobileDevice/Provisioning Profiles` and `~/Library/Developer/Xcode/UserData/Provisioning Profiles` (where Xcode's "Download Manual Profiles" saves), and takes the newest profile that is for exactly that bundle id, has `get-task-allow` (Ad Hoc profiles list devices too, so `ProvisionedDevices` proves nothing), is not Xcode-managed, has not expired, and grants every entitlement in `ios/<target>/<target>.entitlements`.

If the script stops with `No usable development profile for <bundle id>`, it lists each installed candidate with why it was rejected. When none exist, create them. Everything needed is usually already on the account; check first rather than assuming:

```bash
source .env.signing
JWT=$(./scripts/asc-jwt.sh)
curl -sH "Authorization: Bearer $JWT" \
  https://api.appstoreconnect.apple.com/v1/bundleIds/<id>/bundleIdCapabilities   # APP_GROUPS present?
curl -sH "Authorization: Bearer $JWT" https://api.appstoreconnect.apple.com/v1/devices        # device registered?
curl -sH "Authorization: Bearer $JWT" https://api.appstoreconnect.apple.com/v1/certificates   # DEVELOPMENT cert?
```

With those in place, `POST /v1/profiles` with `profileType: IOS_APP_DEVELOPMENT` for each bundle id, referencing the DEVELOPMENT certificate and the devices, then base64-decode `profileContent` into `~/Library/MobileDevice/Provisioning Profiles/<uuid>.mobileprovision`. Verify before rebuilding — a profile missing the group will fail the same way:

```bash
security cms -D -i <profile>.mobileprovision | plutil -p - | grep -A2 application-groups
```

**Note:** Debug stays on `CODE_SIGN_STYLE = Automatic` in the committed project, so a plain simulator build still needs no profiles at all. The specifier is inert until `dev-device.sh` supplies the UUIDs.

---

### `Provisioning Profile "Threadbase Development" does not support the Time Sensitive Notifications capability`

**When:** an on-device build fails after the app's entitlements gained `com.apple.developer.usernotifications.time-sensitive`. Deploy fails the same way on `Threadbase AppStore Distribution`.

**Cause:** a profile's entitlements are fixed when Apple issues it. Enabling the capability on the App ID and saving the profile in the portal issues a new profile with a **new UUID**; every copy of the old one — installed locally or stored in a GitHub secret — still lacks the entitlement.

**Fix:** after saving the profile in the portal, install the new copy (Xcode → Settings → Accounts → Download Manual Profiles, or the ASC API's `profileContent`). `dev-device.sh` picks it up on its own, since the selector requires every entitlement the target declares and prefers the newest profile. For CI, replace the profile secrets (`IOS_PROVISION_PROFILE_B64` + `IOS_PROVISION_PROFILE_UUID` for Deploy, `IOS_ADHOC_PROFILE_B64` for QA) and the matching UUID in `.env.signing`. Confirm from the file, not the portal UI:

```bash
security cms -D -i <profile>.mobileprovision | plutil -p - | grep time-sensitive
```

---

## Native builds / prebuild

### `expo prebuild` wiped the committed native config (SwiftUICore hook, gradle tuning) — SDK 57+

**When:** You run `npx expo prebuild` (or `expo prebuild --platform ios/android`) by hand on this repo after upgrading to Expo SDK 57, and the next build fails — e.g. the Xcode 26 SwiftUICore link error returns, or Android release builds OOM in R8/lint.

**Cause:** Since SDK 57, `expo prebuild` **defaults to `--clean`**: it clears and regenerates `ios/` and `android/` from scratch. This repo checks those directories into git with hand-maintained native config that prebuild does not reproduce:
- `ios/Podfile` post_install — Xcode 26 SwiftUICore linker workaround.
- `android/build.gradle` — bouncycastle version pins (JitPack metadata-timeout workaround).
- `android/gradle.properties` — `-Xmx6144m -XX:MaxMetaspaceSize=2048m` heap tuning for R8/lint.
- `plugins/withAndroidReleaseSigning.js` re-injects the signing block, but is template-shaped for a specific SDK.

**Fix:** Always run `npx expo prebuild --no-clean` on this repo so it patches the existing folders in place instead of regenerating them. If you already ran a clean prebuild, `git checkout -- ios android` to restore the committed config, then `cd ios && bundle exec pod install` (the `bundle exec` keeps CocoaPods on the Gemfile-pinned 1.17.0 — see [`CLAUDE.md`](../CLAUDE.md) → "Native Dependencies After Package Changes").

**Note:** The `ship-ios.sh` / `ship-android.sh` scripts are unaffected — they only prebuild when the native dir is missing (`[[ ! -d ios ]]`), where there is nothing to clean.

---

## Measuring the wrong thing

For continuous cost rather than per-action cost — battery, heat, "the app is hot doing nothing" — the device Time Profiler method, its traps and a worked case study are in [`on-device-profiling.md`](./on-device-profiling.md).

Every entry below is the same failure mode, and it is the dangerous one: the run **starts, looks healthy, and measures the wrong thing**. Nothing in the output announces the problem, so a profile or a screenshot taken this way is plausible and wrong. Each has a different cause — the bundle comes from the wrong tree, the bundler is a different process than you think, or the profiler is pointed at the debugger instead of the app — so fixing one does not protect you from the others.

### Metro bundles the main repo instead of your worktree

**When:** You create a worktree (per [`CLAUDE.md`](../CLAUDE.md) → "Worktrees — Always Outside the Repo Root"), point its `node_modules` at the main checkout with a symlink to save time, then `npx expo start` from the worktree. The app loads, Metro reports a successful bundle, and none of your changes are in it.

**Cause:** Metro resolves the project root *through* the symlink and lands in the main checkout, so it serves that tree's app code. The only tell is in `.expo/dev/logs/start.log`:

```
# wrong — resolved through the symlink into the main repo
{"_e":"metro:bundling:started", ... "entry":"../../tb-mobile/node_modules/expo-router/entry.js"}

# right — resolved inside the worktree
{"_e":"metro:bundling:started", ... "entry":"node_modules/expo-router/entry.js"}
```

**Fix:** Give the worktree a real `node_modules`. On APFS `cp -Rc` clones it in ~20 s and costs no extra disk:

```bash
cp -Rc ../../tb-mobile/node_modules ./node_modules
```

A symlink is still fine for Jest — only Metro follows it into the wrong root.

### `simctl launch` opens the dev-launcher, not the app

**When:** You install a `Debug-iphonesimulator` build and `xcrun simctl launch com.ronenmars.threadbase`. You get the Expo **dev client**'s server-picker rather than Threadbase, so an automated run that looks started never started.

**Fix:** Deep-link straight to the bundle, taking the LAN host from the launcher row (the dev client records the LAN address, not `localhost`):

```bash
xcrun simctl openurl <SIM_UDID> "threadbase://expo-development-client/?url=http%3A%2F%2F<LAN_IP>%3A8081"
```

### Another Metro already holds the default port — you are served someone else's branch

**When:** You `npx expo start` from your worktree and it prints `Port 8081 is running threadbase-mobile in another window` followed by `Skipping dev server`. In non-interactive shells the "use another port instead?" prompt cannot be answered, so **no dev server of yours starts at all** — but the occupied port keeps serving, the app loads, and you are looking at whatever branch that other Metro was launched from.

**Cause:** Concurrent sessions. Worktrees make it normal to have several checkouts, and every one of them defaults to the same port.

**Fix:** Never assume the bundler on the default port is yours. Check which project it belongs to before trusting anything it serves:

```bash
grep -E "Skipping dev server|is running .* in another window" <your metro log>
curl -s localhost:8081/status   # packager-status:running — says nothing about whose
```

Start yours on an explicit free port (`--port 8082`) and point the dev client at that port in the `expo-development-client` deep link above. Leave the other Metro alone unless you know whose it is — it may belong to another session.

### Your `EXPO_PUBLIC_*` trace flag never turned on — because it was only a shell export

**When:** You gate an on-device probe behind a build flag (`const ENABLED = process.env.EXPO_PUBLIC_OPEN_TRACE === '1'`), start Metro with the flag as a shell variable (`EXPO_PUBLIC_OPEN_TRACE=1 npx expo start`), and the trace logs never appear even though the code path is right there. The run looks instrumented and produces nothing, which reads as "the thing I'm tracing never happened."

**Cause:** Expo inlines `EXPO_PUBLIC_*` variables into the bundle from `.env` / `.env.local` files, not from arbitrary shell exports. A shell-only var does not reach the bundle's `expoVirtualEnv.env`, so `process.env.EXPO_PUBLIC_OPEN_TRACE === '1'` compiles to a comparison against `undefined` and `ENABLED` is permanently `false`. Metro's `env: export …` banner lists only what it loaded from files, so the missing name there is the tell.

**Fix:** Put the flag in `.env.local` (gitignored, so it never lands in a PR), then restart Metro with `--clear` so the transform cache is rebuilt with the new env:

```bash
echo 'EXPO_PUBLIC_OPEN_TRACE=1' >> .env.local
npx expo start --port 8081 --clear
```

**Verify it actually inlined** by grepping the served bundle — do not trust the banner. The Expo Router entry bundle is the real one; `/index.bundle` 404s with "Unable to resolve ./index" on this app:

```bash
curl -s 'http://127.0.0.1:8081/node_modules/expo-router/entry.bundle?platform=ios&dev=true&transform.engine=hermes&transform.routerRoot=app' \
  | grep -o 'EXPO_PUBLIC_OPEN_TRACE[^,}]*'   # want: EXPO_PUBLIC_OPEN_TRACE": "1"
```

App `console.log` output forwards to `.expo/dev/logs/start.log` — that is the reliable sink for reading probe output back on the host.

### The dev client keeps serving a stale, disk-cached bundle

**When:** You change the JS (or restart Metro with `--clear`, or fix the `.env.local` above) and the running app does not pick it up. A deep link to the same dev-server URL, `curl http://127.0.0.1:8081/reload`, and a plain `simctl launch` all no-op — the app keeps rendering the old code, so you measure a fix that is not loaded.

**Cause:** The Expo **dev client** caches the last bundle on disk and reuses it. Once it has a cached bundle for a URL, none of the reload paths force a re-fetch from Metro.

**Fix:** Clear the cache by reinstalling, then cold-launch into Metro:

```bash
xcrun simctl terminate <SIM_UDID> com.ronenmars.threadbase
xcrun simctl uninstall  <SIM_UDID> com.ronenmars.threadbase
xcrun simctl install    <SIM_UDID> "$(ls -dt ~/Library/Developer/Xcode/DerivedData/Threadbase-*/Build/Products/Debug-iphonesimulator/Threadbase.app | head -1)"
xcrun simctl openurl    <SIM_UDID> "threadbase://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A8081"
```

Caveat: uninstall wipes AsyncStorage, but the paired-server list and its credentials are in the Keychain and survive a simulator `uninstall`, so the servers reappear after the reinstall (`simctl erase` clears them). See "I reinstalled the app and my paired servers are still there" above. Re-pair only if the list came back empty or a server shows an auth error. Once the app is on the live bundle, ordinary source edits hot-reload via Fast Refresh — no reinstall needed for iteration, only to escape a stale cache.

### The profiler is recording the debugger UI, not the app

**When:** You open React Native DevTools in a browser tab and then start a recording — and get a plausible profile whose Main track is `rn_fusebox.html`, with browser-extension frames and warmup entries in the 3rd-party table.

**Cause:** Chrome's own profiler was opened *on the DevTools tab*. The subject is the DevTools page, not the Hermes runtime on the device.

**Fix:** Open RN DevTools attached to the device — press `j` in the Metro terminal — and record from that window's Performance panel. Sanity-check the Main track names a frame you recognise from the app before reading any number off it.

**Note:** driving the Hermes profiler over CDP directly does not currently work here. `ws://localhost:<port>/inspector/debug?device=…&page=…` accepts the socket (with `Origin` set to the dev server, else it 401s) and then never answers `Runtime.enable` or `Profiler.enable`, on either a live or a stale page id.

### A repeated `simctl openurl` loop measures a screen stack you built, not the app

**When:** You benchmark a screen by opening it in a loop — `xcrun simctl openurl threadbase://` to get back to the hub, then `xcrun simctl openurl threadbase://conversation/<id>` to open it again — and each successive run is slower than the last.
The first is fast, the sixth takes seconds, and the escalation looks like a leak in the screen under test.

**Cause:** the `threadbase://` half. A deep link to the **root** route pushes a *duplicate* hub instead of returning to the existing one, and nothing pops it.
After six iterations the stack holds six live `ProjectsHub` instances, each still subscribed to `sessions-eager` and each re-rendering its full session list on every query and store update.
Returning to the root by URL is what accumulates duplicate hubs. The 2026-08-03 deep-link measurement of leaf routes is historical; current list, notification, and link opens are described in [conversation-open-profile.md](./conversation-open-profile.md#navigation-stacking).
The screen you are timing is queued behind all of them.
Nothing errors, every individual screen behaves correctly, and the timings are real measurements of a state no user can reach.
This is what made [`conversation-open-profile.md`](./conversation-open-profile.md) wrong for three sessions.

**Fix:** pop the screen between iterations instead of re-pushing its parent, and assert the live count rather than assuming it.
`useLiveInstanceCount` in [`lib/openTrace.ts`](../lib/openTrace.ts) logs a `[live]` line on every mount and unmount with the running total — if it climbs past 1, stop and fix the harness before reading any number under it.
[`e2e/perf/conversation-open-loop.yaml`](../e2e/perf/conversation-open-loop.yaml) is the working shape: deep-link in, tap the header back button, repeat.

Tapping the header back button unmounts correctly, so that path does not stack. A homepage or list open still pushes the session or conversation, so leaving returns to the list. A notification tap, cold-start launch, or warm `threadbase://` open replaces a session or conversation that is already showing. A covered session or conversation pauses stream, drain, and poll work and keeps its transcript. Pushing `/` still duplicates the hub; that part of this trap remains the harness's.

**A harness invariant only covers what you thought to name.** The `[live] == 1` check above is correct, and it passed on a run that was worthless: the machine sat at load 7.5–9.9 across 10 cores, so the simulator's JS thread was starved rather than busy, and any instrument built on timer lateness reports that as app work. The load was not the app and not the server it talks to — it was **the apparatus running the investigation**: several concurrent agent sessions, a terminal rendering their output, a bundler and a simulator on one box (57 `claude` processes, 218 `CoreSimulator` processes, 148 leftover `node`/`vitest`). Count processes rather than trusting load average, which reads as unremarkable right up until one simulator turns out to be 218 of the runnable things. Sample during the window, more than once — a single reading catches a peak and reads it as a level.

**The general form, and the reason this entry exists:** an unattended harness is code, and code nobody tested measures whatever it happens to do rather than what it was meant to do. This rig was a deliberate, sensible choice — scripted `openurl` is the only way to drive repeated opens with nobody watching — and it was specified by the same person who wrote the rule about verifying what you are measuring. That is not a contradiction. The rule is habitually applied to the thing under test, and the apparatus is not usually thought of as being under test. It should be: before comparing runs, give the harness one invariant that must hold on every run (live screen count, open handles, cache size, row count) and check it, because otherwise drift in the rig gets absorbed by whichever hypothesis is current and reads as evidence for it.

### `npx tsc` in a fresh worktree reports a clean typecheck it never ran

In a worktree whose `npm ci` has not finished, `npx tsc --noEmit --pretty false` does not run the compiler. npx resolves a placeholder package instead, which prints:

```
This is not the tsc command you are looking for
```

It exits **1** and emits **zero** `error TS` lines, so `grep -c "error TS"` reports `0` — identical to a clean run. The non-zero exit is easy to misattribute to the grep or to a pipeline stage rather than to `tsc`.

The usual trigger is a backgrounded `npm ci` that finishes *after* verification starts. Assert the toolchain before believing a pass, and read the head of the output rather than only counting matches:

```bash
ls node_modules/typescript/package.json   # must exist
npx tsc --noEmit --pretty false > /tmp/t.txt 2>&1; echo "exit=$?"; head -5 /tmp/t.txt
```

Same family as the `EXPO_PUBLIC_*` flag entry above: the command you believe you ran did not run, and its silence reads as success rather than as an error.

---

## Windows dev machine

### `spawn npx ENOENT` when running `npm run dev:metro` / `dev:android:js` on Windows

**When:** Running `npm run dev:metro` (or `dev:android:js`, which wraps the same `scripts/dev-metro.js`) on Windows throws immediately:

```
Error: spawn npx ENOENT
    at ChildProcess._handle.onexit (node:internal/child_process:287:19)
  errno: -4058,
  code: 'ENOENT',
  syscall: 'spawn npx',
```

**Cause:** `scripts/dev-metro.js` calls `spawn('npx', args, {...})` without `shell: true`. Node's `spawn()` talks directly to the Windows `CreateProcess` API and doesn't resolve `.cmd`/`.bat` shims — `npx` on Windows is `npx.cmd`, not a raw executable. `exec()` always goes through `cmd.exe` so it works; bare `spawn()` doesn't unless the shell is explicitly requested.

**Fix (workaround, no code change needed):** Skip the wrapper script and run Expo directly, setting the tunnel URL in the same shell so the child process inherits it:

```powershell
$env:EXPO_PACKAGER_PROXY_URL = "https://<your-tunnel-hostname>"
npx expo start --dev-client
```

### Fresh Windows checkout: `PluginError: Failed to resolve plugin for module "..."` on `expo start`

**When:** On a freshly cloned/pulled Windows checkout, `npx expo start` fails immediately with something like:

```
PluginError: Failed to resolve plugin for module "expo-local-authentication" relative to "<repo>". Do you have node modules installed?
```

even though the package is listed in `package.json` and `package-lock.json`.

**Cause:** The package is missing from `node_modules` despite being present in the lockfile — `npm ls <package>` shows it as absent (`node_modules` had drifted out of sync with the lockfile from an earlier partial/incomplete install).

**Fix:** `npm install` to reconcile `node_modules` with the lockfile, then retry `expo start`.

---

## Jest test suites

### `SessionScreen.*` suites fail in a batch but pass one at a time

**When:** Running the integration suites together — `npx jest`, `npm run test:integration`, or `npx jest --testPathPatterns "SessionScreen"` — several `SessionScreen.*` suites fail, but re-running any one of them alone passes. The reported errors are often unrelated to each other and shift between runs.

**Cause:** Those suites each render the full session screen with fake timers, WebSocket stubs and long backstop timeouts, so they are heavy. Jest's default parallel workers oversubscribe the machine and the slower workers miss timing-dependent assertions. This is environmental, not a defect in the code under test.

**Fix:** Verify them serially:

```bash
npx jest --ci --runInBand --testPathPatterns "SessionScreen"
```

**The trap runs both ways — do not use this to wave failures away.** A batch failure can be a load artifact *or* a real defect, and they look identical in the batch output. Always confirm by re-running the single suite in isolation:

- Passes alone → load artifact, ignore it.
- Fails alone → real defect, fix it.

During the 2026-07-22 integration snapshot, four genuinely broken suites were nearly dismissed as flakes on this basis, while two others really were load artifacts. Only the isolation re-run distinguished them.

### Suites known to be load-sensitive

These pass in isolation and on a green full run, but can fail under a loaded parallel run. Re-check in isolation before investigating:

| Suite | Typical symptom |
|---|---|
| `__tests__/e2e/feedback-flow.test.tsx` | exceeds the 5 s per-test timeout (also fails on `main`, Windows only) |
| `__tests__/unit/components/servers/CacheAlertModal.test.tsx` | assertion timeouts |
| `__tests__/integration/conversation-live-view.test.tsx` | streamed-event assertions |
| `__tests__/integration/conversation-detail-gating.test.tsx` | render timeouts |
| `__tests__/integration/conversation-search-anchor.test.tsx` | render timeouts |

### `npx jest` reports "No tests found" in a git worktree

**When:** A worktree created under `.claude/` (e.g. `.claude/worktrees/<name>`) reports `No tests found` with `0 matches`, and scripts like `npm run test:i18n` look broken even though they work in the main checkout.

**Cause:** `jest.config`'s `testPathIgnorePatterns` excludes `\\.claude\\`, so every test path inside such a worktree is filtered out. Nothing is wrong with the test or the script.

**Fix:** Create worktrees **outside** `.claude/` — e.g. `worktrees/<name>` alongside the repo. To run in place anyway, override the ignore list:

```bash
npx jest --testPathIgnorePatterns "/node_modules/"
```

Note that the override also re-enables `__tests__/unit/scripts/`, which the main config excludes deliberately (it runs under `jest.config.scripts.js` via `npm run test:scripts`) and which fails on Windows. Ignore those failures.

Each worktree needs its own `npm ci` — jest resolves modules from the worktree root, not the main checkout.

### `npx jest` hangs with no output in a fresh worktree

**When:** The first `npx jest` run in a newly created worktree prints nothing at all — no `PASS`, no `FAIL`, not even a suite header — and stays that way for tens of minutes. `npx jest --listTests` in the same worktree answers instantly, so discovery and module resolution are fine.

**Cause:** watchman. A new worktree is an unknown root, so watchman crawls it from scratch, and jest blocks on that crawl before running anything. The tell is that the jest process sits at **0% CPU** with a couple of seconds of accumulated CPU time — it is waiting, not working:

```bash
ps -o pid,etime,time,%cpu -p $(pgrep -f "[j]est" | tr '\n' ',' | sed 's/,$//')
```

An elapsed time of minutes against a `TIME` of seconds means the crawl, not a slow suite. `--listTests` on the same worktree returns immediately and prints watchman's own recrawl warning, which is what names the culprit.

**0% CPU on its own does not name watchman.** A suite that finished and left an open handle idles exactly the same way, and `--watchman=false` does nothing for it — see the next entry. What separates them is whether jest printed anything before going quiet: no output at all is the crawl, a complete `PASS` / `Tests:` summary followed by silence is an open handle. Check that first, because the two remedies do not overlap.

**Fix:** skip watchman — jest falls back to its own crawler, which is fast enough here:

```bash
npx jest --ci --runInBand --watchman=false --testPathPatterns "<suite>"
```

The warning also suggests clearing watchman's state for the path (`watchman watch-del <worktree> ; watchman watch-project <worktree>`); that route is untried here, and `--watchman=false` needs no daemon interaction, which makes it the safer default in a throwaway worktree.

### `react-native-css-shim-coverage` fails three tests on a clean `main`

Symptom: `__tests__/unit/react-native-css-shim-coverage.test.js` reports three failures listing `react-native` exports the shim lacks (`EventEmitter`, `NativeComponentRegistry`, …), on a checkout with no changes.

Cause: `npm ci --ignore-scripts` also skips `postinstall`, which runs `patch-package` and applies `patches/react-native-css+*.patch`. The test checks the patched shim, so an unpatched install fails it. CI runs the scripts and is unaffected.

Fix: after installing a worktree this way, run the patch yourself.

```bash
npm ci --ignore-scripts && npx patch-package
```

### `npx jest` finishes a passing run and then never exits

**When:** The suite reports `PASS` and a full `Tests:` summary, and then the process just sits there at **0% CPU** — the same tell as the watchman crawl above, which is what makes this one easy to misdiagnose. Left running it looks like a hang, and `--watchman=false` does not help because watchman was never involved. Jest says so itself, below the summary where it is easy to scroll past:

```
Jest did not exit one second after the test run has completed.
```

**Cause:** an open handle — a timer, socket or subscription a test left running. The run is complete and its results are valid; only teardown is stuck. This is not one bad suite: on 2026-08-02, `conversation-detail-gating`, `SessionCard` and `conversation-resume-collision` all did it on an unmodified `main`, while the pure-unit `resumeSession-cache` exited immediately. Assume any integration suite that renders a component can do this.

One handle has since been identified concretely, which is useful because it shows the delay is finite rather than a true hang. A `QueryClient` a test constructs itself is never cleared, so React Query schedules `setTimeout(gcTime)` for each cached query once it goes unused, and node will not exit while that timer is pending. Measured on 2026-08-12: `useConversations.test.tsx -t "partial failure"` finishes its tests in 1.4s and the process then exits on its own at 305s — the 5-minute default `gcTime`, to the second. The same file's `retention gcTime` tests were still alive at 400s, because `useConversation` sets a 7-day `gcTime` (`hooks/useConversations.ts:423`) and that becomes the timer the whole file waits on.

The correlation is with suites that build their own client, not with `test-utils/createWrapper` — `conversation-search-anchor` calls `createWrapper` twelve times and exits in 19s, while `useSessionActions.resume` builds one client and never exits. Clearing the wrapper's client would therefore fix nothing; the 16 suites that construct their own are the ones to change if anyone wants the leak gone rather than worked around.

**Fix:** `--forceExit`. Everything printed above the hang is real, so the run can be trusted. Every `test:*` script already passes it, so this only comes up on a hand-rolled `npx jest`:

```bash
npx jest --ci --runInBand --forceExit <suite>
```

`--detectOpenHandles` names the culprit if you want to fix the leak rather than work around it, but it serialises the run, so keep it for diagnosis rather than routine use.

**Why this matters beyond the annoyance:** a batch run that hangs after some suites have already passed is easy to kill and read as "the suite hangs", which is how a passing run gets recorded as a failure. Scroll up before concluding anything — the summary is usually already there.

---

## CI signals

Every entry here is a case where the signal is misleading rather than the code being wrong — CI or `gh` reports something that looks conclusive and is not.

### A green PR whose CI ran nothing (`[skip-ci]`)

**When:** The required checks on a PR go green in seconds instead of minutes, and you take that as proof the merge is safe.

**Cause:** `.github/workflows/test.yml` greps the head commit subject and the PR title for the bracketed `[skip-ci]` tag and skips the heavy step, while still *reporting* every required context as success. It has to report success — a job skipped via a job-level `if:` reports "skipped", which never satisfies a required check and would leave the PR permanently un-mergeable. The `commit-msg` hook adds `[skip-ci]` automatically to any commit touching none of the paths in `scripts/git-hooks/ci-paths.txt`, so this arrives without anyone opting in. See [`ci-significant-paths.md`](./ci-significant-paths.md).

**Fix:** Judge the run, not the badge. A real `Type check` takes minutes; seconds means nothing executed. Before trusting green on a merge that matters, confirm the PR title does not carry `[skip-ci]`. For a push run, check the head commit subject instead. If the relevant title or subject is tagged, remove the tag and trigger a fresh run rather than reasoning about whether the skip was harmless.

**The trap inside the trap (historical):** the gate used to search the commit message **plus the PR title and body**, matched with a literal `grep -F`. So *writing* the bracketed tag anywhere in a PR description skipped that PR's suite — including in a sentence explaining that the suite should not be skipped. This is not hypothetical: PR #474, whose purpose was correcting claims about this gate, skipped its own run that way, and PR #525 had to avoid reproducing the literal tag in its own body for the same reason. The gate was narrowed to only the commit subject and the PR title — never either body — precisely to close that hole, so a PR can now discuss or quote the tag freely in its description without tripping the skip.

### A PR *can* test its own workflow change — `pull_request` runs the head's file

**When:** You change something in `.github/workflows/` and cannot tell whether the PR's own CI run exercised the new version or the one still on `main`. It decides whether the change is verified before merge or only after.

**Cause:** Not a failure — a fact worth knowing, because guessing it wrong in either direction is expensive. A `pull_request` event evaluates the workflow from the **PR head**, not from the base branch. So a workflow edit takes effect on the very PR that introduces it, and you can prove a CI change works before merging it.

**Evidence, rather than the docs:** PR #529 narrowed the `[skip-ci]` gate to the commit subject and PR title. Its own `Gate` step ran while `main` still carried the old three-source version, and the job log shows the *new* script executing, with `PR_BODY` absent from the step's `env:` block entirely:

```
Run commit_subject="${HEAD_COMMIT_MSG%%$'\n'*}"
    haystack="${commit_subject}
    ${PR_TITLE}"
env:
  HEAD_COMMIT_MSG:
  PR_TITLE: fix(ci): scope the skip-ci gate to the commit subject and PR title
```

That version existed only on the PR branch at the time.

**How to check it yourself for any workflow change:** read the job log, not the summary. `gh run view <run-id> --log` prints each `run:` block verbatim along with its resolved `env:`, so you can see which version of the script executed and what inputs it was given. The `env:` block is the stronger signal of the two — an input that is absent cannot be matched, which is a structural guarantee rather than a behavioural one.

**Corollary:** a workflow change that lands unverified did not have to. If a CI edit is worth making, its own PR is the place to prove it.

### A stacked PR looks un-CI'd but isn't

**When:** A PR whose base is another feature branch rather than `main`, where you assume CI didn't really run and verify locally instead.

**Cause:** The opposite of the usual setup. `test.yml`'s `pull_request` trigger has **no `branches:` filter**, so it fires for a PR targeting any base branch. Stacked PRs get the same `Type check` / `Unit tests` / `Integration tests` / `Lint` / `i18n` run as anything targeting `main`.

**Fix:** Trust the checks — but read them, since this depends on the trigger staying unfiltered. If `test.yml` ever gains a `branches:` filter on `pull_request`, this reverts and stacked PRs really would need local verification.

### A non-zero `gh pr merge` says nothing about whether the merge happened

**When:** You squash-merge and `gh` exits non-zero. Both of these occurred on 2026-08-03, hours apart, and they point in **opposite directions**:

| Error | Merge actually… | `gh pr view --json state` |
| --- | --- | --- |
| `failed to run git: fatal: 'main' is already used by worktree at '…/tb-mobile'` | **succeeded** | `MERGED`, with a `mergeCommit` |
| `GraphQL: Base branch was modified. Review and try the merge again.` | **did not happen** | `OPEN`, `mergeCommit: null` |

**Cause:** `gh pr merge --delete-branch` does two things — a GitHub API call, then local cleanup — and returns one status for both. The worktree error is the *second* phase failing after the first succeeded: `--delete-branch` tries to check out the base branch, and `main` is held by the primary worktree, so no other worktree may take it. The remote branch is deleted; only the local switch fails. The base-branch error is the *first* phase failing because `main` moved between your rebase and the merge call.

**Fix:** Confirm against the artefact, never the exit code:

```bash
gh pr view <N> --json state,mergedAt,mergeCommit
```

If it merged, finish the cleanup by hand from the worktree:

```bash
git checkout --detach <merge-sha> && git branch -D <branch>
git fetch origin --prune
```

If it did not, re-fetch, rebase onto the new `origin/main`, wait for the CI re-run the force-push triggers, and merge again.

**Why this entry is a law rather than a caution.** With one instance it reads as "this command sometimes lies in a known direction", which is still actionable by adjusting your reading of it. With two instances pointing opposite ways, the exit status is not biased — it is **uninformative**. That is worse than having no signal, because a status that is right about half the time still looks like evidence, and will be read as evidence under time pressure. The general rule: when a command does two things and returns one status, that status is a summary you cannot invert. Ask the system what state it is in.

### `gh pr checks` reports `pending` long after the run finished

**When:** You are gating a merge on CI and `gh pr checks <N>` still lists a job as `pending`. You wait, re-poll, and eventually start looking for a stuck runner — while the job has in fact been green for several minutes.

**Cause:** `gh pr checks` reads a *cached projection* of the PR's check state, and that cache lags the underlying check-runs. On 2026-08-09, merging #551, it reported `Integration tests: pending` for roughly eight minutes after the run had completed. The two sources disagreed outright at the same moment:

```
$ gh pr checks 551
Integration tests: pending          ← cached projection

$ gh run view 31328545660 --json status,jobs
run: completed
Integration tests: completed/success  ← the run itself
```

**Fix:** Ask for the check-runs on the head SHA. That endpoint is the authority; `gh pr checks` is a convenience view over it:

```bash
SHA=$(gh pr view <N> --json headRefOid -q .headRefOid)
gh api "repos/RonenMars/threadbase-mobile/commits/$SHA/check-runs" \
  -q '.check_runs[] | "\(.name)\t\(.status)/\(.conclusion // "-")"'
gh api "repos/RonenMars/threadbase-mobile/commits/$SHA/status" -q .state   # Snyk et al. are commit statuses, not check-runs
```

Note that a PR's *commit statuses* (Snyk) and its *check-runs* (Actions jobs) are separate APIs — `check-runs` alone will not show Snyk, which is why both calls are listed. Poll loops that gate a merge should use these, not `gh pr checks`.

**Two further variants, found in tb-streamer after the above was written.** Both are worse than the lag, because neither has a waiting period that clears them:

**Variant 1 — immediately after a force-push, `gh pr checks` returns the *previous* head's results.** Not stale-as-in-pending: confident, well-formed, complete output describing a commit that no longer exists. A rebase-and-push loop that checks straight after pushing can therefore read a full green from the run before the one it just triggered, and merge on it. This never bit the 2026-08-09 mobile merges only because every poll there slept 20–30s first, which happens to outlast the window — luck, not design.

**Variant 2 — `commits/<sha>/check-runs` omits commit statuses.** Hardening a poll loop against variant 1 by pinning it to the head SHA opens this one: Snyk is a *commit status*, so a SHA-pinned check-runs monitor sees 11 of 12 and never mentions the twelfth. It does not report the twelfth as missing or pending — it reports success over a set that silently excludes it. Fixing the first false signal introduced the second.

**The rule both point at: resolve the head SHA first, then poll *both* endpoints against it.** Name the object you are asking about instead of letting the tool infer it from the PR — inference is what goes stale on a force-push, and endpoint choice is what silently narrows the set:

```bash
SHA=$(gh pr view <N> --json headRefOid -q .headRefOid)   # resolve once, after the push
gh api "repos/<owner>/<repo>/commits/$SHA/check-runs" -q '.check_runs[] | "\(.name)\t\(.conclusion // .status)"'
gh api "repos/<owner>/<repo>/commits/$SHA/status"     -q '.state'   # statuses live here, not above
```

**Why this sits beside the entry above it.** Both are `gh` summarising a system it does not own, and both fail the same way: they return something plausible instead of erroring. `pending` is indistinguishable from a job that really is queued; the previous head's green is indistinguishable from this head's.

This family is now large enough to state as a law rather than a list. Within a single day's integration work, in this repo and in tb-streamer:

| Signal | Plausible wrong answer it gave |
|--------|-------------------------------|
| a borrowed `node_modules` (see "Measuring the wrong thing") | a green 155-suite run against the wrong dependency versions |
| zsh's `:e` / `:s` modifiers in `git show "$B:path"` | every commit reports "no such file", which reads as a finding |
| `gh pr diff --name-only` on a PR based on another PR | 67 files for a PR that owns 2 |
| `gh pr checks` while a run is finishing | `pending` for ~8 minutes after all jobs succeeded |
| `gh pr checks` right after a force-push | the previous head's complete, confident results |
| `commits/<sha>/check-runs` alone | 11 of 12, with the twelfth never mentioned |
| a Dependabot group PR title | one package named, three moved |
| an `ignore` entry whose `dependency-name` does not match | silently no rule at all |

**Not one of these errored.** Every one returned a well-formed answer to a question slightly different from the one asked — and two of them were introduced *by hardening against another one*, which is the part that makes the family self-sustaining. The law: **name the object you are asking about, and ask the system that owns it.** Where a tool infers the object (which head? which endpoint? which member of the group?), that inference is the bug surface, not the value it returns.

### A Dependabot group PR does what its title says *plus* whatever else the group resolved

**When:** You review a grouped dependency PR by its title, conclude the bump is contained, and merge. The title named one package; the lockfile moved several.

**Cause:** GitHub titles a grouped update after the update it considers primary, not after the group's full resolution. #586 was titled `bump undici from 6.27.0 to 6.28.0 in the npm_and_yarn group` and its body documented only undici's three GHSAs — but the lockfile carried three packages:

| Package | Move | Reaches |
|---------|------|---------|
| `undici` | 6.27.0 → 6.28.0 | `@sentry/cli` — build machine only |
| `nanoid` | 3.3.17 → 3.3.18 | `expo-router`, `@gorhom/portal` — **runtime, in the shipped bundle** |
| `postcss` | 8.5.25 → 8.5.26 | `@expo/metro-config`, `tailwindcss` — build time |

Tracing only the named package gave "build-machine hygiene, no runtime exposure", which was true of undici and wrong about the PR: `nanoid` ships to devices. The conclusion was not too optimistic, it was **scoped to the wrong object**.

**Fix:** read the diff, never the title. Every version transition, and where each package enters:

```bash
git diff origin/main HEAD -- package-lock.json | grep -E '^[+-] +"version":'
node -e "const l=require('./package-lock.json');for(const[p,v]of Object.entries(l.packages||{})){const d={...v.dependencies,...v.devDependencies,...v.optionalDependencies};if(d['<pkg>'])console.log(p+' -> '+d['<pkg>'])}"
```

Then give the squash commit a title naming every member, so the record does not inherit the omission.

**Also check direction.** A group can move a package *backwards*: tb-streamer's #441 re-bumped `nanoid`/`postcss` that were already present while regressing `@types/node` 26.1.2 → 26.1.1, `@types/semver` 7.8.0 → 7.7.1 and `tar` 7.5.22 → 7.5.21. A grouped title reads identically whether the members advance or retreat.

---

## Maestro / iOS Simulator automation

### SpringBoard crashes in `XCTAutomationSupport` during Maestro

**When:** An iOS 26.x Maestro run fails around keyboard dismissal or accessibility-tree capture, and macOS writes a crash report that looks like a system crash rather than an app crash.

**Diagnosis:** Check the crash-report header and crashed thread. This signature belongs to the simulator automation stack:

- `Process: SpringBoard` and `Identifier: com.apple.springboard`
- `Parent Process: launchd_sim`
- `Coalition: com.apple.CoreSimulator.SimDevice.<UDID>`
- a crashed frame in `XCTAutomationSupport`

Those fields identify the iOS Simulator named by `<UDID>`. They rule out both the Threadbase process (`com.ronenmars.threadbase`) and any connected physical iPhone. `xcrun simctl list devices booted` lists the booted simulators; physical devices do not appear in that output.

**Cause:** The recorded 2026-08-20 incident was an `EXC_BAD_ACCESS` in `SpringBoard`'s `XCTAutomationSupport` frame immediately after Maestro 2.8.0 failed `hideKeyboard` on iOS 26.5 and captured the accessibility hierarchy. That timing and stack identify a CoreSimulator/XCTest automation failure. The crash report does not identify an application frame or prove the deeper Apple-framework defect.

**Fix:** Do not change Threadbase runtime code for this signature. Avoid `hideKeyboard` in iOS 26.x Maestro flows; scroll the keyboard-aware screen until the next control is visible. `pressKey: Enter` is acceptable only for a single-line input whose return action is known not to alter the tested value. If SpringBoard does not recover, restart only the simulator named by the coalition UDID, then rerun the flow.

### Unpaired Maestro `launchApp` lands on the language step, not the hub

**When:** A flow walks skip-onboarding to the empty hub, then a later flow (or
`simctl terminate` + launch) uses `launchApp` with `clearState: false`. Maestro
may still report `hub-screen` visible, then fail on `hub-settings-btn`. The
failure screenshot is `> 01 / LANGUAGE`.

**Cause:** `AuthGate` in `app/_layout.tsx` (`shouldRedirectToOnboarding`) sends any
route with no paired servers to `/onboarding`. It does not read
`threadbase_onboarded`. Skip-onboarding writes that flag, but a JS remount with
`activeServerIds.length === 0` still redirects. `hub-screen` can be a leftover
hierarchy from the previous flow; the language step is what is on screen.

**Fix:** Do not split unpaired visual captures across two `launchApp`s. The
Settings theme gallery (`e2e/native-liquid-glass-settings-themes.yaml`) walks
language → welcome → pair-later → done → hub in the same flow, then opens
Settings. Details:
[`e2e/visual/native-liquid-glass/README.md`](../e2e/visual/native-liquid-glass/README.md).

### Maestro `takeScreenshot` captures a blank glass frame

**When:** The first screenshot after `launchApp: clearState: true` is a nearly
empty dark screen (status bar plus a thin accent line) even though
`extendedWaitUntil` on `onboarding-language-cta` passed.

**Cause:** The CTA is already in the accessibility tree; native `expo-glass-effect`
chrome has not painted. Accessibility-visible is not the same as pixels.

**Fix:** `waitForAnimationToEnd` immediately before each `takeScreenshot` in the
native liquid glass visual flows. Re-run; do not treat the blank PNG as a
product regression.

---

## iOS Simulator console noise

### `CHHapticPattern` / `CHHapticEngine` "hapticpatternlibrary.plist" errors flooding the log

**When:** Running the app in the iOS Simulator, the console fills with repeated `[CoreHaptics] CHHapticPattern.mm:487 +[CHHapticPattern patternForKey:error:]: Failed to read pattern library data` / `UIKBFeedbackGenerator: Error creating CHHapticPattern` errors whenever a haptic feedback call fires (e.g. `Haptics.impactAsync()`).

**Cause:** The Simulator doesn't ship the `hapticpatternlibrary.plist` that real devices have for the Core Haptics pattern library. Any `UIFeedbackGenerator` call hits this and logs the failure, but it's silently swallowed — no crash, no visible effect on the app. Simulator-only; doesn't happen on a real device (which has the physical Taptic Engine's pattern library).

**Fix:** None needed — don't add app code to suppress it. If it's genuinely annoying during dev, filter it at the terminal/log level instead: pipe `xcodebuild`/`simctl log stream` output through `grep -v CHHapticPattern` locally rather than touching the app.

---
