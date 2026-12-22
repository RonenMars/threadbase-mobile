# Multi-flow runs

Design for starting a multi-agent session with a chosen **flow**, and for following, deciding, stopping and repeating its runs on the phone.
The plan is [feat-multi-flow-runs](https://github.com/RonenMars/threadbase/blob/main/docs/plans/2026-12-17-2231-feat-multi-flow-runs-plan.md) in the `threadbase` repo; this covers its Phase 4, the app.

## Built

- Flow picker over Browse, and over its full Recents list: one row per flow with its steps, shown only when the multi-agent setting is on and the streamer reports `flows`.
- Unfinished sessions of a folder, opened from Resume on a recent folder.
- Step strip and one card per attempt. A check that sent the work back is marked as such, and a card opens that attempt's full output, read-only.
- The run is read from the streamer on open and after a reconnect, and that answer wins over the live frames. Frames only move it forward in between.
- Decision card with an optional note, on the options that take one.
- Agent questions offer suggested answers, free text and Stop the run. Chat about this stays specific to terminal sessions.
- Stop, a line saying how the run ended, and run again: from the start, or from the step where it ended.
- Older streamer (no `flows`): Browse and the conversation work as before.

## Proof

The worker's recorded `build-feature` run, shipped in `@threadbase-sh/agent-types`, drives both checks through `e2e/recorded-run.js`:

- `RecordedRun.test.tsx` replays it into the conversation view and reads back every attempt, the answered decision and the ending.
- `e2e/multi_agent_flow_run.yaml` starts it on the mock server, answers the spec decision and the database question, then stops a second run.

## Designed, not built

Listed under "Deferred to Follow-Up Work" in the plan.

- Opening an attempt in the full conversation screen. The attempt screen is read-only.
