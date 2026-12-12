---
name: web-test
description: Test a feature or bug fix end to end with the Threadbase streamer and the tb-mobile app running in web, driven in Google Chrome. Starts an isolated streamer and the mobile web build, checks the change in the browser, and reports evidence. Use when the user says test in web, run it in Chrome, check this in the web app, or asks to verify a streamer change in the mobile app without a phone.
---

# Web test (streamer + mobile web, Chrome)

Runs a streamer checkout on a spare port in a throwaway home, points tb-mobile's web build at it, and checks one change in Chrome.
It starts local processes only: never deploy, push or touch the real streamer on 8766 or `~/.threadbase`.

`STREAMER` and `MOBILE` are worktrees of tb-streamer and tb-mobile, cut from `origin/main` or the PR branch being checked (`git -C <repo> worktree add ~/dev/worktrees/<repo>/<slug> -b <type>/<slug> <base>`).
If the change is in one repo, the other stays on `origin/main`.
A worktree has no `node_modules`: run `npm ci` in each first.

## 1. Decide what to check

Read the change before starting anything: `gh pr diff <n>`, or the issue or bug the user named.
Write each behaviour down as "do X, expect Y".
Every check ends in an observed result, not "looks fine".
If the change is not visible in the app (a build script, a type declaration), say so and test it with a command instead of a browser.

## 2. Start the streamer

In `$STREAMER`, `npm run build`.
Port 8799 must be free first: `lsof -nP -iTCP:8799 -sTCP:LISTEN` prints nothing.
A listener there is a leftover from an earlier run, and the new streamer would fail with `EADDRINUSE` while every check still reached the old one.
Stop it only if you started it; otherwise ask.

```sh
S=$(mktemp -d /tmp/tbs.XXXXXX); KEY="tb_$(openssl rand -hex 16)"
mkdir -p "$S/.threadbase" "$S/.claude/projects"; chmod 700 "$S/.threadbase"
printf 'api_key: %s\nbrowse_root: %s\nbrowser_cors: http://127.0.0.1:8081\n' "$KEY" "$HOME" > "$S/.threadbase/server.yaml"
HOME="$S" node dist/cli.cjs serve --port 8799 --prod > "$S.log" 2>&1
```

Run it with `run_in_background`.
Once it answers, record the PID of the process actually listening, `lsof -nP -t -iTCP:8799 -sTCP:LISTEN`, not the shell's `$!`.
`browser_cors` names `127.0.0.1:8081` because that is the origin the browser uses (step 4).
`--prod` is how launchd runs the artifact and skips the dev takeover, so no supervisor is consulted.
`browser_cors` is what lets the web page call the streamer: without it every request fails in the browser with no server-side error (the streamer's `docs/troubleshooting.md`).
The throwaway home has no conversations; copy a fixture in (`__tests__/fixtures/providers/claude-code/2.1.214/conversation.jsonl` into `$S/.claude/projects/-tmp-smoke/<sessionId>.jsonl`, as `scripts/smoke-isolated.sh` does) when the check needs history.

Prove it with requests that could fail, not only `/healthz`:

- `curl -s localhost:8799/healthz` has `"ok":true`.
- `curl -s -o /dev/null -w '%{http_code}' localhost:8799/api/conversations` is `401`.
- The same call with `-H "Authorization: Bearer $KEY"` is `200`.

Starting a live session spawns the real `claude` binary and spends tokens, so start one only when the change needs it, and keep prompts to one short sentence.

## 3. Start the mobile web build

In `$MOBILE`, `npm run web`, ready when `http://127.0.0.1:8081` answers.
`CI=1` skips Metro's interactive prompt but also turns file watching off ("Metro is running in CI mode, reloads are disabled"): code you change on disk afterwards is not served until you restart Metro.
Before you trust any result, prove the page runs the code you mean to test: fetch the entry bundle (`curl -s '<the entry.bundle URL from the page's script tag>'`) and look for a string that exists only in the change (a new prop, style or testID), or its absence for the old code.
`npm run web:export` plus a static server is the alternative when Metro is too slow, as the mobile Playwright suite does (`e2e/web/playwright.config.ts`).

## 4. Drive it in Chrome

Load the Chrome tools first (`Skill("claude-in-chrome")`), call `tabs_context_mcp`, and open the app in a new tab at `http://127.0.0.1:8081`, never `http://localhost:8081`.
The browser tools drive the user's own Chrome profile, and they cannot open an incognito window.
Each origin has its own storage, and `localhost:8081` holds whatever the user paired in their own web sessions: opening it loads their real servers and connects to them.
`127.0.0.1:8081` is a separate origin, but it keeps the pairing from the last test run, so start clean.
Clear it with `javascript_tool` (`localStorage.clear(); sessionStorage.clear(); for (const d of await indexedDB.databases()) indexedDB.deleteDatabase(d.name)`), then reload and confirm onboarding shows.

Call `read_console_messages` and `read_network_requests` once before the flow: they record only from their first call, and the record resets on each page load.

- Pair through the onboarding paste path with `localhost:8799` and the throwaway key: language CTA, welcome CTA, "paste" card, URL and token inputs, handshake CTA, `pair-confirm-add-btn`, notifications CTA, done CTA. Never focus, type or paste into the token input with the keyboard: a password manager extension (1Password) answers with an alert that blocks every browser tool, and it can only be cleared by navigating away. Set both inputs from `javascript_tool` instead, with the native value setter and an `input` event (`Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', {bubbles: true}))`), and click the CTAs by `ref`. Read the key into the page from a loopback one-shot server or a local file, never into the transcript.
  The `testID`s are in `e2e/web/smoke.spec.ts` (`startManualPairing`) in the mobile repo, which is the source of truth when the screens change.
  A rejected key shows "The server rejected this API key".
- To skip onboarding on later runs, seed localStorage as that spec's `SEEDED` state does (`threadbase_servers` plus `threadbase_api_key_<serverId>`).
- Run every check from step 1.
  When the claim is "this change fixes X", add a control: put the old code back, restart Metro, repeat the same flow in a fresh session and see X fail, then restore the change.
  A control that ran against the new code proves nothing, so confirm the bundle first (step 3).
  Take a screenshot at each decision point and record a GIF for a multi-step flow.
- After the flow, read the console (`read_console_messages`, pattern `error|warn`) and the network (`read_network_requests`, filter `8799`).
  Because the browser's record resets on each load, the streamer's own log is the full record of status codes: `grep -a '\[req\]' "$S.log"` lists every request as `[req] GET /api/... → 200 12ms`.
  Client console output also reaches it through `POST /api/__client-log`, as `[client]` lines.
  A failed request or an uncaught error is a finding even when the screen looks right.
- Do not trigger `alert`, `confirm` or `prompt` dialogs: they block the browser tools.
  If a click may open one, warn the user first.

Also run the tests that already cover the area (`__tests__` in the streamer, and `npm run web:export && npm run test:e2e:web` in `$MOBILE`, which uses a mock server and so is a regression check, not proof about this streamer).

## 5. Clean up and report

Clear the `127.0.0.1:8081` storage again (step 4) so the throwaway pairing does not outlive its key, and close the tab.
Stop every process you started by the PIDs you recorded, then `rm -rf "$S" "$S.log"`.
Confirm ports 8799 and 8081 are free.

Report per check: what you did, what you saw, pass or fail, with the screenshot or response.
Say plainly what you did not check.
When a finding becomes an issue, label each claim in it as verified (with `file:line`, a response or a quoted log line, and the date) or suspected, and check a suspicion against the code before writing it down: a "may do the same" that nobody read the code for is how a wrong claim ends up in the tracker.
Count results with a command (`gh pr checks ... | awk`, the test runner's summary) rather than by eye, and quote the counts.
Never report a pass for a step you could not run.

## Never

- Use port 8766, `~/.threadbase`, `scripts/deploy.sh` or the launchd service.
- Open the app at `http://localhost:8081`: that origin holds the user's real pairing.
- Print or commit a key, or paste the real key from `~/.threadbase/server.yaml` into a page.
- Leave a process running, or push, merge or comment on an issue as part of a test run.
