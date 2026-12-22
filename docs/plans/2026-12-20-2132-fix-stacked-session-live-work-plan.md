---
title: Stacked session live work - Plan
type: fix
date: 2026-12-20
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Stacked session live work - Plan

## Goal Capsule

- **Objective:** Opening sessions from the homepage, then from later notifications, leaves one live session or conversation on screen, and only that visible screen talks to the streamer.
- **Means:** Replace the showing live surface on notification, deep-link, and cold-start opens, and pause stream, drain, and poll work on any covered session or conversation (KTD1, KTD2).
- **Authority:** Product behavior is owned by the Requirements. Mechanism is owned by the Key Technical Decisions. A unit may not widen either.
- **Stop if:** A warm `threadbase://` open cannot be steered onto the same replace rule without changing homepage push behavior. Record that gap and keep the live-work pause, which does not depend on the replace rule.
- **Execution profile:** Characterization coverage first, then the navigation rule, then the focus gates. No streamer change.
- **Finish:** Implementation, unit and integration tests, and the doc corrections in this plan. Shipping is a separate request.

---

## Product Contract

### Summary

A notification or deep link that opens while a session or conversation is already showing replaces that surface. Opening from the homepage still pushes, so leaving returns to the list. A screen that stays mounted under another screen stops streaming, draining, and polling until it is focused again.

### Problem Frame

Homepage rows and notification taps both call `router.push`. On the installed Expo Router, a push of `/session/<id>` or `/conversation/<id>` adds another screen, including a second copy of the same id. A later notification can therefore sit on top of a session the user opened from the homepage, and a further notification can sit on top of that.

The session stack sets `activityEnabled`, but the native stack hides a screen only when two screens sit above it. The screen directly underneath stays mounted and active. Conversation screens live on the root stack, which does not enable Activity, so they stay mounted at any depth.

Focus already pauses some work: conversation drain, the conversation 3-second poll, the subagent count poll, and the focus-scoped `releaseSession`. Other work is tied to mount. `useTerminalStream` keeps its listeners, its silence timer, and its reconnect `subscribe_session`. `useConversationStream` keeps its frame listeners. Live session chat drain stays enabled for the whole mount. The session screen's AppState listener still force-reconnects and sends `hold_session`. The multi-agent view acquires the session for the whole mount. A covered screen can therefore keep talking to the server.

`docs/conversation-open-profile.md` and `docs/troubleshooting.md` still say these leaf routes do not accumulate. That 2026-08-03 measurement drove deep links on an older router. It does not describe the current push path.

### Requirements

**Opening**

- R1. A homepage, hub, or other in-app list open of a session or conversation pushes, so leaving that screen returns to the list.
- R2. A notification tap, a cold-start launch, or a warm `threadbase://` open that lands while a session or conversation is already showing replaces that showing surface.
- R3. After R2, Back does not walk through earlier notification or deep-link hops.
- R4. Opening the session or conversation that is already showing does not add another copy of that screen.

**Live work**

- R5. Only the focused session or conversation screen acquires its session stream, subscribes to terminal output, drains conversation history, and runs the live polls that screen owns.
- R6. A covered screen keeps its rendered transcript. Pausing live work does not clear live-only bubbles or reset the terminal buffer.
- R7. Returning focus to a covered screen resumes the live work R5 paused, and catches the transcript up.
- R8. In-session drill-in may still push: a subagent, a history-search conversation, or a fork parent. The covered screen pauses under R5 and resumes under R7.
- R9. App-level listeners in `app/_layout.tsx` keep receiving frames. They are not per-screen live work.

**Docs**

- R10. `docs/conversation-open-profile.md` and `docs/troubleshooting.md` describe the current stacking behavior of notification taps, cold start, and homepage pushes.

### Key Decisions

- **Replace the showing live surface on notification and link opens.** Governs R2, R3. Chosen over leaving the stack and relying only on pause, because Back would otherwise walk every notification hop.
- **Homepage and list opens keep pushing.** Governs R1. Chosen over replacing every open, because leaving a homepage-opened session should return to the list.
- **Pause covered screens without unmounting them.** Governs R5, R6, R8. Chosen over hiding covered screens with Activity, because hiding runs effect cleanups and `useConversationStream` clears `liveMessages` on cleanup.
- **Drill-in stays a push.** Governs R8. Chosen over replacing drill-in targets, because the user needs to return to the parent session or conversation.

### Actors

- A1. The person using the app, who opens sessions from the homepage and from notifications.
- A2. The streamer, which receives session subscriptions, terminal subscribes, and conversation drains from whichever screens are live.

### Key Flows

- F1. Homepage then notifications
  - **Trigger:** A1 opens session A from the homepage, then taps a notification for session B, then a notification for session C.
  - **Actors:** A1, A2
  - **Steps:** A is pushed. B replaces A. C replaces B. Only C holds live work.
  - **Outcome:** The visible screen is C. Back from C follows C's existing leave rule. A and B are not under C.
  - **Covered by:** R1, R2, R3, R5
- F2. Drill-in and return
  - **Trigger:** A1 opens a subagent, history search, or fork parent from the showing session or conversation.
  - **Actors:** A1, A2
  - **Steps:** The target pushes. The covered screen pauses live work and keeps its transcript. Back focuses the covered screen, which resumes live work.
  - **Outcome:** The parent transcript is still there, and only the focused screen talks to A2.
  - **Covered by:** R5, R6, R7, R8

### Acceptance Examples

- AE1. Covers R2, R5. Given session A is showing, when a notification for session B is tapped, then B is showing, A is not under B, and A is not subscribed, draining, or polling.
- AE2. Covers R1. Given the homepage is showing, when a session row is opened, then that session is pushed and leaving it returns to the homepage.
- AE3. Covers R4. Given session A is showing, when a notification for session A is tapped, then the stack still has one session A screen.
- AE4. Covers R6, R7, R8. Given session A is showing and a subagent conversation is pushed, when that conversation is focused, then A is not streaming. When the user goes back, A is focused, its transcript is intact, and its live work resumes.
- AE5. Covers R2. Given conversation A is showing, when a notification resolves to conversation B, then B replaces A.

### Scope Boundaries

**In scope**

- Notification tap, cold-start, and warm deep-link opens of session and conversation routes.
- Live work owned by a session screen, a conversation screen, and the stream hooks those screens mount.
- The two docs that currently deny this stacking.

**Out of scope**

- Streamer protocol, push delivery, and notification payload shape.
- A navigator rewrite, or changing session header Back away from `router.replace('/')`.
- App-level WebSocket listeners in `app/_layout.tsx`.
- Making every in-app `router.push` replace.

**Considered and not built**

- Lowering the session stack Activity threshold, or enabling Activity on the root stack, as the pause mechanism. Hiding a screen runs effect cleanups. `useConversationStream` clears live messages on cleanup, which would drop live-only bubbles (R6). Revisit only if a later measurement shows a covered screen still does live work after the focus gates land, and the cleanup can preserve the transcript.
- `dangerouslySingular` on the session and conversation screens. It changes navigate identity for every open of those routes, including paths this plan leaves as pushes. The replace rule is limited to notification and link opens.

### Success Criteria

- After homepage session A, notification B, and notification C, only C is mounted as the live surface, and only C holds a session subscription.
- A covered session or conversation issues no terminal subscribe, conversation drain, or live poll until it is focused again.
- Homepage open and Back still return to the list.
- Drill-in still opens, and returning restores the parent transcript and its live work.

---

## Planning Contract

### Key Technical Decisions

- KTD1. **One open helper for notification, cold start, and warm links.** The helper pushes when the focused route is not a live session or conversation, and replaces when it is. `app/_layout.tsx` currently `router.push`es both the notification listener and the cold-start path. Warm URLs are delivered by Expo Router linking, which navigates and, for a different `[id]`, stacks. The helper is the single place that applies R2. Homepage and list call sites stay on `router.push` (R1).
- KTD2. **Focus gates the live work; the screen stays mounted.** Blur releases the session hold, drops terminal subscribe and the silence timer, stops reconnect resubscribe, stops conversation frame handling that would drain or append, stops live-chat drain, and stops the session AppState reconnect and `hold_session`. Focus reverses those. Cleanup that clears transcript state stays on unmount only (R6).
- KTD3. **Conversation frame listeners may stay mounted while blurred, and must not drain or grow the paused snapshot.** `app/conversation/[id].tsx` already keeps the stream mounted while the user pauses, because tearing it down clears `liveMessages`. The same rule applies to blur. Drain on `conversation_updated` runs only while focused.
- KTD4. **Activity stays as it is.** The session stack keeps `activityEnabled` at the native default threshold of 2. The root stack stays without Activity. Pause does not depend on either (see Scope Boundaries).
- KTD5. **Correct the stacking docs in the same change.** The 2026-08-03 leaf-route claim is what a later reader would use to dismiss this bug (R10).

### High-Level Technical Design

```mermaid
flowchart TB
  open[Open request] --> source{Source}
  source -->|Homepage or list| push[router.push]
  source -->|Notification, cold start, or warm link| showing{Live session or conversation focused?}
  showing -->|No| push
  showing -->|Yes| replace[Replace the showing surface]
  push --> focus[Focused screen runs live work]
  replace --> focus
  focus --> covered[Any screen left underneath pauses live work and keeps its transcript]
```

Warm-link delivery is the open mechanism inside KTD1. Implementation confirms how a running-app URL reaches the router, then routes that open through the same helper. If that intercept would also change homepage pushes, stop and keep the focus gates.

### Assumptions

- The scope above is the plan's scope. The request was to write the plan after that scope was proposed.
- `resolveTapRoute` may turn a session target into a conversation path. The helper receives the resolved path and applies R2 to whichever live surface is showing.
- Session header Back remains `router.replace('/')`. Conversation Back remains `goBackOrHub`. R3 is satisfied for notification hops because those hops replace rather than stack.
- Installed Expo Router is 58.0.31. `package.json` declares `~58.0.34`. Stacking claims in this plan were checked against 58.0.31: push always adds a `[id]` screen, and navigate of a different `[id]` also stacks.
- No GitHub issue was found for this stacking behavior. None is required to implement the plan.

### Sequencing

1. U1 lands the helper and the notification and cold-start call sites, with characterization of the current push stack.
2. U2 routes warm links through the same helper, after the intercept is confirmed.
3. U3 and U4 pause session and conversation live work. They can follow U1. They do not depend on U2.
4. U5 updates the docs after the navigation behavior is the one the tests lock.

---

## Implementation Units

### U1. Replace the showing live surface on notification and cold-start opens

- **Goal:** A notification tap or cold-start launch replaces a session or conversation that is already showing, and otherwise pushes.
- **Requirements:** R1, R2, R3, R4
- **Dependencies:** None
- **Files:**
  - Create: `lib/openLiveSurface.ts`
  - Create: `__tests__/unit/lib/openLiveSurface.test.ts`
  - Modify: `app/_layout.tsx`
  - Modify: `__tests__/unit/lib/coldStartDeepLink.test.ts` only if the cold-start caller assertion lives there
- **Approach:**
  1. Add a helper that takes the resolved path and the current focused route.
  2. Push when the focused route is the homepage, onboarding, or any route other than a live session or conversation.
  3. Replace when the focused route is `/session/<id>` or `/conversation/<id>`.
  4. Switch the notification listener and the cold-start effect in `app/_layout.tsx` to the helper. Leave `resolveTapRoute` as the path resolver.
  5. Leave homepage, hub, shelf, and drill-in `router.push` call sites unchanged.
- **Execution note:** Start with a failing unit test for the helper's push-versus-replace decision, including the already-showing same id.
- **Patterns to follow:** `lib/goBackOrHub.ts` takes the router methods it needs, so the decision stays unit-testable without mounting the navigator.
- **Test scenarios:**
  - Focused route is `/`, resolved path is `/session/a?server=s1`: the helper pushes.
  - Focused route is `/session/a`, resolved path is `/session/b?server=s1`: the helper replaces.
  - Focused route is `/session/a`, resolved path is `/conversation/c?server=s1`: the helper replaces.
  - Focused route is `/conversation/c`, resolved path is `/session/b?server=s1`: the helper replaces.
  - Focused route is `/session/a`, resolved path is `/session/a?server=s1`: the helper does not push a second copy.
  - Focused route is `/session/new`: the helper pushes, because the start screen is not a live session surface.
- **Verification:** The helper tests pass. A notification tap while a session is showing leaves one live surface. A homepage row open still pushes.

### U2. Send warm deep links through the same open rule

- **Goal:** A `threadbase://` URL delivered while the app is running follows R2.
- **Requirements:** R2, R3, R4
- **Dependencies:** U1
- **Files:**
  - Modify: `app/_layout.tsx`
  - Modify: `lib/openLiveSurface.ts`
  - Modify: `__tests__/unit/lib/openLiveSurface.test.ts`
  - Modify: `lib/coldStartDeepLink.ts` only if the warm path needs the same URL parse `sessionRouteFromUrl` already owns
- **Approach:**
  1. Confirm how a URL delivered to a running app is applied. `lib/coldStartDeepLink.ts` says Expo Router handles that case, and `app/_layout.tsx` reads only `Linking.getInitialURL`.
  2. Route that warm open through the U1 helper after the same `resolveTapRoute` step the cold-start path uses.
  3. Do not change homepage push behavior to get this intercept.
- **Execution note:** Confirm the warm-link entry on the installed router before changing navigation. If the intercept cannot be limited to link opens, stop this unit and leave U3 and U4 as the live-work fix.
- **Test scenarios:**
  - A warm URL for session B while session A is focused replaces A with B.
  - A warm URL for session A while session A is focused does not add a second A.
  - A warm URL while the homepage is focused pushes, matching R1.
- **Verification:** The warm-link tests pass, or the unit is stopped with the intercept gap recorded and U3 plus U4 still landed.

### U3. Pause session live work while the session screen is blurred

- **Goal:** A session screen that is mounted and not focused does no session stream, terminal subscribe, live-chat drain, or AppState reconnect work.
- **Requirements:** R5, R6, R7, R8
- **Dependencies:** None
- **Files:**
  - Modify: `hooks/useTerminalStream.ts`
  - Modify: `hooks/useConversationStream.ts`
  - Modify: `components/conversation/LiveConversationView.tsx`
  - Modify: `components/conversation/MultiAgentConversationView.tsx`
  - Modify: `app/session/[id].tsx`
  - Modify: `__tests__/unit/hooks/useTerminalStream.watchdog.test.tsx`
  - Create: `__tests__/unit/hooks/useTerminalStream.focus.test.tsx`
  - Create: `__tests__/unit/hooks/useConversationStream.focus.test.tsx`
  - Modify: `__tests__/integration/components/SessionScreen.externalGate.test.tsx` or a nearby SessionScreen suite if the AppState gate needs a screen-level assertion
- **Approach:**
  1. Make the terminal stream's mount subscription, silence timer, and reconnect `subscribe_session` follow focus. Blur releases the hold and stops the timer. Focus subscribes again.
  2. Keep the terminal buffer across blur.
  3. Make `useConversationStream` acquire and apply frames only while focused, and keep `liveMessages` across blur. Unmount still clears them.
  4. Pass `drainEnabled` from focus into the live chat `useConversation` call in `LiveConversationView`. The conversation screen already does this.
  5. Acquire the multi-agent session only while that view is focused.
  6. Run the session screen AppState reconnect and `hold_session` only while that screen is focused.
  7. Leave `SubagentSection` as it is. The session screen already passes `active={isFocused}`.
- **Execution note:** Add characterization coverage for the current blur behavior before changing the hooks. The mount-lifetime subscribe is the defect; a test that only checks `releaseSession` on blur will miss the reconnect resubscribe.
- **Patterns to follow:** `app/conversation/[id].tsx` already gates drain with `drainEnabled: isFocused` and the 3-second poll with `useFocusEffect`. `useTerminalStream` and `useConversationStream` already acquire on focus and release on blur; the mount effects undo that release.
- **Test scenarios:**
  - Terminal stream focused: `subscribe_session` is sent and the session is acquired.
  - Terminal stream blurred: the session is released, the silence timer does not force a reconnect, and a later `connected` status does not send `subscribe_session`.
  - Terminal stream focused again: `subscribe_session` is sent again, and the previous lines are still in the buffer.
  - Conversation stream blurred: frames for that session do not append, and `liveMessages` from before the blur are still returned.
  - Live chat blurred: `useConversation` is called with drain disabled.
  - Multi-agent view blurred: `releaseSession` runs, and focus acquires again.
  - Session screen blurred, then AppState becomes `active`: that screen does not call `forceReconnect`.
  - Session screen blurred, then AppState becomes `background`: that screen does not send `hold_session`.
- **Verification:** The hook tests pass. The SessionScreen suites are re-run alone with `npx jest --ci --runInBand --testPathPattern "SessionScreen"` if a batch run fails.

### U4. Pause conversation-screen live work that still runs while blurred

- **Goal:** A covered conversation screen does not drain on `conversation_updated` and does not keep a session hold.
- **Requirements:** R5, R6, R7
- **Dependencies:** U3, because the conversation screen uses `useConversationStream`
- **Files:**
  - Modify: `app/conversation/[id].tsx`
  - Modify: `__tests__/integration/conversation-live-view.test.tsx`
- **Approach:**
  1. Keep the existing focus gates for drain and the 3-second poll.
  2. Ignore `conversation_updated` drains while the screen is blurred. The pause control can still learn that the conversation is live.
  3. Rely on the U3 stream change for the session hold and for live frame application.
  4. Keep the rendered transcript across blur, matching the existing pause behavior.
- **Test scenarios:**
  - Conversation screen blurred: a `conversation_updated` frame for that id does not call `triggerDelta`.
  - Conversation screen focused: the same frame drains.
  - Conversation screen blurred, then focused: the transcript shown before the blur is still shown, and drain resumes.
- **Verification:** The conversation live-view suite passes, including the blur cases.

### U5. Correct the stacking docs

- **Goal:** The troubleshooting and conversation-open docs describe the current push and live-work behavior.
- **Requirements:** R10
- **Dependencies:** U1, U3, U4
- **Files:**
  - Modify: `docs/conversation-open-profile.md`
  - Modify: `docs/troubleshooting.md`
- **Approach:**
  1. Replace the claim that notification, cold-start, and session leaf pushes do not accumulate.
  2. State the measured 2026-08-03 result as historical, and state the current rule: list opens push, notification and link opens replace a showing live surface, and a covered screen pauses live work.
  3. Keep the separate finding that pushing `/` duplicates the hub. This plan does not change that path.
- **Test expectation:** none -- documentation only.
- **Verification:** Both docs match the behavior U1 through U4 landed. Neither doc still says a notification `router.push` cannot stack a session screen.

---

## Verification Contract

- `npm run lint`
- `npm run typecheck`
- `npm run test:ci`
- `npm run test:scripts`
- SessionScreen suites, if the batch run reports a failure: `npx jest --ci --runInBand --testPathPattern "SessionScreen"`
- Manual check on a simulator or device: homepage session A, notification B, notification C. Only C is showing. Back does not reveal B or A. A homepage open still returns to the list. A subagent drill-in returns to an intact parent transcript.

E2E mock coverage is optional for this change. Add a Maestro flow only if the manual check cannot be repeated from the unit and integration tests. If a flow is added, put it on the `test:e2e:mock` list in `package.json` and prefer `testID`.

---

## Definition of Done

- R1 through R10 hold.
- U1, U3, U4, and U5 are landed. U2 is landed, or stopped with the warm-link intercept gap recorded and the focus gates still landed.
- The tests named in the units pass.
- No abandoned helper, singular-route experiment, or Activity-threshold experiment remains in the diff.
- The two stacking docs no longer deny the current push behavior.

---

## Sources & Research

- `app/_layout.tsx`: notification listener and cold-start effect both `router.push` the resolved path. `session_ready` does not navigate.
- `lib/coldStartDeepLink.ts`: `resolveTapRoute` may rewrite the path to a conversation href. Warm URLs are described as handled by Expo Router.
- `app/session/_layout.tsx`: session stack sets `activityEnabled`. The comment says a covered session stays mounted and slows the app as sessions accumulate.
- `node_modules/expo-router` 58.0.31: `StackClient` sets `activityDefaultThreshold` to 2. `useActivityMode` hides a screen when `screensAbove >= hideWhenNestedAtLevel`, and a threshold of 1 hides as soon as the screen loses focus. Stack `PUSH` adds a route. `NAVIGATE` of a different singular id sets `shouldCreateSingularRoute` and also adds a route.
- `hooks/useTerminalStream.ts`: focus acquires and releases the session. The mount effect subscribes, runs the silence timer, and resubscribes on reconnect.
- `hooks/useConversationStream.ts`: focus acquires and releases. The mount effect also holds the stream and keeps frame listeners until unmount, and its cleanup clears `liveMessages`.
- `app/conversation/[id].tsx`: drain and the 3-second poll follow focus. The `conversation_updated` listener stays mounted and drains while the screen is mounted.
- `components/conversation/LiveConversationView.tsx`: `useConversation` is called without `drainEnabled`.
- `components/conversation/MultiAgentConversationView.tsx`: `acquireSession` runs for the whole mount.
- `app/session/[id].tsx`: AppState reconnect and `hold_session` run while the screen is mounted. Header Back is `router.replace('/')`.
- `docs/conversation-open-profile.md` and `docs/troubleshooting.md`: both still say notification and cold-start leaf pushes do not accumulate.
