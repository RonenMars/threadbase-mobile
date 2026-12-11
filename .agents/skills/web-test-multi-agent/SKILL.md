---
name: web-test-multi-agent
description: Test a feature or bug fix end to end with the streamer in multi-agent mode and the mobile app running in web, driven in Google Chrome. Starts Temporal, the tb-multi-agent worker, an isolated streamer and the mobile web build, then checks the change in the browser and reports evidence. Use when the user says test in web with multi agent, run the multi-agent test, check this in Chrome with multi-agent, or asks to verify a multi-agent change in the app.
---

# Web test, multi-agent mode

Runs the real stack on spare ports and checks one change in Chrome. It starts local processes and spends API tokens; it never deploys, pushes or touches the real streamer on 8766 or `~/.threadbase`.

`STREAMER`, `MOBILE` and `MULTI_AGENT` below are the worktrees under test (cut from `origin/main`, or the PR branch being checked). Run `npm ci` in each first: a worktree has no `node_modules`.

## 1. Decide what to check

Read the change before starting anything: `gh pr diff <n>`, or the issue or bug the user named. Write down each behaviour to verify as "do X, expect Y". Every check ends in an observed result, not "looks fine".

## 2. Start the services

Prove each one is up with a real request, not only `/healthz`. Start long-running ones with `run_in_background`. Before each start, its port must be free (`lsof -nP -iTCP:<port> -sTCP:LISTEN` prints nothing): a leftover listener makes the new process fail with `EADDRINUSE` while every check still reaches the old one. Stop a leftover only if you started it; otherwise ask. Once a service answers, record the PID of the process listening on its port (`lsof -nP -t -iTCP:<port> -sTCP:LISTEN`) for step 5, not the shell's `$!`.

1. Preconditions, by presence only: `command -v temporal`, and the worker's key. The worker loads `$MULTI_AGENT/.env` itself and that file wins over the shell (`override: true`), so the key counts as present when `grep -q '^ANTHROPIC_API_KEY=.\+' "$MULTI_AGENT/.env"` succeeds, or when `[ -n "$ANTHROPIC_API_KEY" ]` holds and `.env` has no empty `ANTHROPIC_API_KEY=` line (an empty one shadows the shell value). A worktree has no `.env` (it is gitignored), so copy the root checkout's: `cp <tb-multi-agent root>/.env "$MULTI_AGENT/.env"`. Never print the key or the file. If either precondition is missing, stop and say which.
2. Temporal: `temporal server start-dev --ui-port 8233`.
3. Worker: in `$MULTI_AGENT`, `PROGRESS_HMAC_SECRET=<s> npm run worker`. The secret must equal the streamer's.
4. Streamer: in `$STREAMER`, `npm run build`, then on port 8799 in a throwaway HOME:

```sh
S=$(mktemp -d /tmp/tbs.XXXXXX); KEY="tb_$(openssl rand -hex 16)"; mkdir -p "$S/.threadbase"; chmod 700 "$S/.threadbase"
printf 'api_key: %s\nbrowse_root: %s\nbrowser_cors: http://127.0.0.1:8081\n' "$KEY" "$HOME" > "$S/.threadbase/server.yaml"
HOME="$S" MULTI_AGENT_FLOW=true PROGRESS_HMAC_SECRET=<s> node dist/cli.cjs serve --port 8799 --prod --multi-agent-flow > "$S.log" 2>&1
```

   `browser_cors` is what lets the web page call the streamer; without it every request fails in the browser with no server-side error. It names `127.0.0.1:8081` because that is the origin the browser uses (step 3). A key made for a throwaway HOME may be typed into the UI; never use the real key from `~/.threadbase/server.yaml`.
5. Prove multi-agent mode, with a request that could fail: `curl -s -X POST -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' -d '{}' localhost:8799/api/sessions/start` must answer 200 with `"status":"running"`. A PTY-mode answer, or `TEMPORAL_UNAVAILABLE`, means the stack is not what you think it is.
6. Mobile: in `$MOBILE`, `npm run web`, ready when `http://127.0.0.1:8081` answers.

## 3. Drive it in Chrome

Load the Chrome tools first (`Skill("claude-in-chrome")`), call `tabs_context_mcp`, and open the app in a new tab at `http://127.0.0.1:8081`, never `http://localhost:8081`. The browser tools drive the user's own Chrome profile and cannot open an incognito window. Each origin has its own storage, and `localhost:8081` holds whatever the user paired in their own web sessions: opening it loads their real servers and connects to them. `127.0.0.1:8081` keeps the pairing from the last test run, so start clean: clear it with `javascript_tool` (`localStorage.clear(); sessionStorage.clear(); for (const d of await indexedDB.databases()) indexedDB.deleteDatabase(d.name)`), then reload and confirm onboarding shows.

Call `read_console_messages` and `read_network_requests` once before the flow: they record only from their first call, and the record resets on each page load.

- Pair through the onboarding paste path with `localhost:8799` and the throwaway key: language CTA, welcome CTA, "paste" card, URL and token inputs, handshake CTA, `pair-confirm-add-btn`, notifications CTA, done CTA. The `testID`s are in `e2e/web/smoke.spec.ts` (`startManualPairing`) in the mobile repo, which is the source of truth when the screens change. A rejected key shows "The server rejected this API key".
- To skip onboarding on later runs, seed localStorage as that spec's `SEEDED` state does (`threadbase_servers` plus `threadbase_api_key_<serverId>`).
- Run every check from step 1. Take a screenshot at each decision point, and record a GIF for a multi-step flow.
- After the flow, read the console (`read_console_messages`, pattern `error|warn`) and the network (`read_network_requests`, filter `8799`). Because the browser's record resets on each load, the streamer's own log is the full record of status codes: `grep -a '\[req\]' "$S.log"` lists every request as `[req] GET /api/... → 200 12ms`, and client console output arrives there as `[client]` lines. A failed request or an uncaught error counts as a finding even when the screen looks right.
- Do not trigger `alert`, `confirm` or `prompt` dialogs; they block the browser tools. If a click may open one, warn the user first.

## 4. What multi-agent mode must show

Check these on top of the change itself. They are the contract in the streamer's `docs/multi-agent-mode.md`.

| Action | Expect |
|---|---|
| Start a conversation | 200, `status: "running"`; the session carries `multiAgent: true` and has no terminal, so the app shows the conversation |
| Send input | 202 `{turnId, status: "queued"}`; session `running` until the turn ends, then `waiting_input` |
| Send a second input mid-turn | 429 `SESSION_BUSY` with `retryAfterMs`; the app waits and retries rather than showing an error |
| Reload the page | The conversation still holds each prompt and each final answer, read from `<sessionId>.jsonl` |
| Stop | 200 `{event: "stopped"}`, session `idle` |

Keep prompts to one short sentence: every turn costs tokens.

Also run the tests that already cover the area: `rg -l -i 'multi.?agent' __tests__` in each repo, and `npm run web:export && npm run test:e2e:web` in `$MOBILE` as a regression check (it uses a mock server, not this stack).

## 5. Clean up and report

Clear the `127.0.0.1:8081` storage again (step 3) so the throwaway pairing does not outlive its key, and close the tab. Stop every process you started, by the PIDs you recorded (the streamer, `npm run web`, the worker and `temporal`), then `rm -rf "$S" "$S.log"`. Confirm ports 8799, 8081 and 7233 are free.

Report, per check: what you did, what you saw, pass or fail, with the screenshot or the response. Say plainly what you did not check. Never report a pass for a step you could not run.

## Never

- Use port 8766, `~/.threadbase`, `scripts/deploy.sh` or the launchd service.
- Open the app at `http://localhost:8081`: that origin holds the user's real pairing.
- Print or commit a key, or paste a real key into a page.
- Leave a process running, or merge, push or comment on an issue as part of a test run.
