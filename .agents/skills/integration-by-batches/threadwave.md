# ThreadWave names

**ThreadWave** is Threadbase's method for integration, validation and release readiness.
**A ThreadWave** is one batch: one or more PRs integrated, built, validated and approved together, then landed through each repo's own process.
Its PRs may be independent or depend on each other.
It may need another wave, cross-repo validation, CI only or manual QA, and it may go through several builds.
It is not a release: merging a wave ships nothing by itself.

The names are for people.
Commands, files, markers, log lines, field names and spec keys keep their existing names.
Standard terms stay standard: commit, pull request, workflow run, deployment, branch protection, semantic version.

## Terms

| Say | It is | In files and tools |
|---|---|---|
| Wave Run | one complete session, from scan to cleanup | the run directory, `run` |
| Wave Plan | the proposed waves and their order | `<date>-batched-qa-plan.md` |
| ThreadWave (plural ThreadWaves) | one batch | `batch`, the batch issue |
| Wave Build | the testable artifact | `build` |
| Wave Revision | one build of a wave: R1, R2, … | build key `<sha7>-r<n>` |
| Wave Validation | the QA plan | `tests`, the issue checklist |
| Validation Check | one scenario | a test id such as `T1` |
| Wave Finding | a defect or regression found in validation | `knownIssues` |
| Wave Verdict | the final result for one revision | the `qa_verdict` line |
| Wave Dependency | a prerequisite, often in the other repo | `dependsOn` |
| Wave Checkpoint | a point where state is published or the user decides | the lifecycle table in [github-tracking.md](github-tracking.md) |
| Wave History | earlier runs and earlier revisions' results | run directories, the issue's history block |
| Wave Dashboard | the shared Project, `ThreadWave` | `tb-qa.mjs bootstrap` |
| Upcoming Waves | the user-facing preview | label `threadwave:preview` |

A validation result belongs to one Wave Revision.
Quote it with the revision (`TW-M12/R2`) or the build key.

## Identifiers and titles

| Thing | Form | Where it comes from |
|---|---|---|
| Wave | `TW-M<n>` (mobile), `TW-S<n>` (streamer) | the batch issue's GitHub number |
| Revision | `TW-M12/R2` | wave id and the build counter |
| Run | `WR-2026-01-01_10-00` | the run directory's timestamp |

Take ids from the `wave`, `revision` and `waveRun` that `publish` and `pull` print.
Before the first publish a wave has only its batch name (`B1`).
Ids stay the same across retries, rebuilds, sessions and syncs.

| Issue | Title | Written by |
|---|---|---|
| Wave | `[TW-M12] Mobile — Message actions` | `publish` |
| Availability tracker | `[TW-S14] Dependency — Workspace API availability` | `publish` |
| Finding | `[TW-M12] Finding — Session reconnection regression` | by hand |
| Run | `[WR-2026-01-01_10-00] Integration Run` | by hand |

A title says what changed, so it reads without PR numbers.
A finding normally goes in the wave's `knownIssues`.
Open a separate finding or run issue only when the user asks for one: write the body to a file, pass `tb-qa.mjs check` on it, then create it with `gh issue create` and the labels `threadwave` plus `threadwave:finding` or `threadwave:run`.

## Labels and status

`publish` sets `threadwave`, the repo label (`threadwave:mobile` or `threadwave:streamer`), and where they apply `threadwave:cross-repo`, `threadwave:dependency` and `threadwave:preview`.
`tb-qa` stays on every record, because the tool finds records by it.
Cards that `tb-qa.mjs sync` adds are ordinary issues, not wave records: it sets no QA Stage and adds no label.

Status lives only in the Project's `QA Stage` field, with its plain names: Queued, Building, Blocked, Ready for QA, In QA, Needs Fix, Validated, Landing, Merged, Released, Cancelled.

## Requests

These work alongside "batch the open PRs" and the other existing phrases.
The skill's hard rules apply to every row: a request for a wave is not permission to deploy, merge or publish beyond what the user already allowed.

| The user says | Do |
|---|---|
| "Create a new ThreadWave." / "Plan a Wave Run for all open PRs." / "Group the open PRs into ThreadWaves." | Steps 0–2; stop at the Wave Plan |
| "Start the next ThreadWave." | Step 3 for the next wave in plan order, once the one before it has landed |
| "Deploy the current Wave Build." | Step 5, including the QA target question and the deployment rules |
| "Show me the active ThreadWaves." | `report`; leave out Queued, Merged, Released and Cancelled |
| "What should I validate?" | `pull` each wave in Ready for QA or In QA; list its unticked checks with the build key |
| "Show all blocked Waves." | `report`, then `deps` for each Blocked wave to say what it waits for |
| "Resume the active Wave Run." | read the run directory, then "Resuming" in [github-tracking.md](github-tracking.md) |
| "Synchronize my Wave Validation results." | `pull`; report ticks, notes, `/qa` comments and conflicts; publish only after the conflicts are settled |
| "Create a Wave Finding for this regression." | Step 6: trace it, add `knownIssues`, publish Needs Fix |
| "Which Streamer Wave is blocking Mobile?" | `deps` on each open mobile spec |
| "Rebuild the current ThreadWave." | rebuild per Step 6; a new build is a new revision and needs its own verdict |
| "Show the differences between Wave Revisions." | compare the two build SHAs in the log with `git diff --stat`, and the results in the issue's history |
| "What's coming in the next ThreadWave?" | the next wave in the plan, described by user value; say it is not released |
| "Generate release notes from validated ThreadWaves." | waves in Validated, Landing, Merged or Released; mark all but Released "not yet released" |

## Tone

Professional, concise, accurate and transparent.
Say what happened: "The next wave is ready for validation.", "This wave is waiting for a Streamer dependency.", "A new Wave Build is available.", "Validation identified a regression.", "The current wave has landed."

## Public text

Anything about Upcoming Waves is for users: describe what they will notice, not branches, files or infrastructure.
It follows "Public content" in [github-tracking.md](github-tracking.md).

| Section | Stages |
|---|---|
| Coming in the next wave | Queued, Building, Blocked |
| Currently being validated | Ready for QA, In QA, Needs Fix, Validated, Landing, Merged |
| Recently shipped | Released |

Call something shipped or released only at Released, which needs a published release that contains it.
