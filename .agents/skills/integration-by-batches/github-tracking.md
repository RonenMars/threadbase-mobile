# GitHub QA tracking (`tb-qa.mjs`)

Reference for agents running `integration-by-batches`.
Setup, the board and the human workflow: the umbrella repo's `docs/integration-qa-tracking.md`.

`tb-qa.mjs` is beside this file and needs only `node` and an authenticated `gh`.
It never merges, never deploys, and never writes a `qa_head` or `qa_verdict` line.
A tick, a card move or a `/qa pass` comment is never permission to merge.

## Who holds what

| Fact | Authority |
|---|---|
| Manual results recorded remotely (ticks, notes, `/qa` comments) | the batch issue |
| Stage | the card's `QA Stage` |
| Execution state, evidence, approval (`qa_head`, `qa_verdict`) | the run's engineering log |
| What the batch should say (PRs, tests, build, dependencies) | the spec file |

## Spec

One JSON file per batch at `$RUN_DIR/qa/<batch>.json`.
Edit the spec and publish; don't edit the tool's sections on GitHub.

```json
{
  "repo": "threadbase-mobile",
  "run": "2026-01-01_10-00",
  "batch": "B1",
  "title": "Composer fixes",
  "summary": "User-facing description. This text is public.",
  "scope": "Paired",
  "userFacing": true,
  "prs": [{ "number": 11 }, { "number": 21, "repo": "threadbase-streamer", "note": "counterpart" }],
  "tests": [{ "id": "T1", "text": "Open a session", "expected": "the status chip shows", "paths": ["components/chip.tsx"] }],
  "dependsOn": [{
    "repo": "threadbase-streamer", "issue": 40, "level": "qa", "condition": "deployed",
    "localPr": 11, "upstreamPr": 21, "contract": "GET /api/info reports savedItems"
  }],
  "validation": ["tsc and the full test suite: no new failures against the baseline"],
  "knownIssues": []
}
```

- `repo`: `threadbase-mobile` or `threadbase-streamer`. `run`, `batch` and test ids: letters, digits, `.`, `_`, `-`.
- `scope`: `CI only`, `Device`, `Streamer` or `Paired`.
- `kind`: `batch` (default) or `availability`, a narrow record that only tracks whether a backend is available.
- `title` names the change; `publish` adds the wave id and the repo name ([threadwave.md](threadwave.md)).
- `userFacing: true` adds the `threadwave:preview` label, which the Upcoming Waves view filters on.
- Keep test ids stable. `paths` lets a tick survive a rebuild (below).
- No HTML comment markers anywhere in the spec.

`build` is added once there is one. `sha` is the full 40 characters, and `contains` lists each own PR with its full head.

```json
{ "sha": "<40 hex>", "qaTag": "test-…", "contains": [{ "pr": 11, "head": "<40 hex>" }],
  "artifacts": [{ "platform": "ios", "appVersion": "1.0.0", "buildNumber": 12, "workflowRunId": 123,
    "firebaseReleaseId": "…", "verification": "<the release-list line naming that release id and build number>" }] }
```

```json
{ "sha": "<40 hex>", "version": "<version /healthz reported>", "target": "local", "checkpoint": "…",
  "contains": [{ "pr": 21, "head": "<40 hex>" }],
  "verification": { "healthVersion": "<same version>", "dirty": false } }
```

The first block is mobile, the second streamer. `target` is `local` or `demo`, never a hostname.
A `local` version must contain the first 7 characters of the sha.
Optional: `changedFrom` and `changedPaths` (the diff from the previous build), and `retired: true` once the build is no longer deployed.
After merging and releasing, add `"release": { "squash": [{ "pr": 11, "sha": "…" }], "version": "<release tag>" }` at the top level.

## Commands

`S` is the spec and `L` the run's engineering log.

| Command | Does |
|---|---|
| `bootstrap [--dry-run] [--rename]` | checks every field's name and type, then creates or completes the Project, fields, labels and views; prints manual steps. A field with another type or a name GitHub reserves stops it with nothing changed. `--rename` gives a board with an earlier title the ThreadWave title, replaces a description or README that is still exactly an earlier generated text (an edited one stays), renames its earlier views and replaces view filters an earlier bootstrap generated (any other filter is reported and kept): a public change, so run it only when the user asks |
| `publish --spec S --log L [--stage X]` | creates or updates the batch issue and its card; repeating it changes nothing |
| `pull --spec S --log L` | reads ticks, notes, `/qa` comments, dependencies and stage; prints `conflicts`, `warnings` and `next` |
| `deps --spec S --log L [--apply] [--gate qa\|merge\|release]` | judges dependencies; `--apply` blocks or unblocks the card; `--gate` exits 3 while closed |
| `report [--run ID]` | wave records by stage; other cards on the board are left out |
| `sync [--exclude R#N]… [--approve R#N]… [--journal P] [--apply]` | adds the open issues of the Threadbase repositories to the board as cards; a dry run without `--apply`. See Sync below |
| `sync --rollback [--journal P] [--apply]` | archives the cards `sync` added that are still on the board; a dry run without `--apply`; deletes nothing |
| `check FILE…` | runs the sensitive-content rules on files |

`publish` and `pull` print `wave`, `waveRun` and `revision`.

`--no-project` skips every Project call, for a token without the `project` scope. Stages are then only in the issue's stored state.
`--dry-run` on `publish` prints the body and writes nothing.

| Exit | Meaning | Do |
|---|---|---|
| 0 | ok | |
| 1 | error | read it; a retry is safe |
| 2 | usage or spec | fix the input |
| 3 | gate or guard closed | report the reasons; never work around them |
| 4 | permission or rate limit | report it; for a scope error the user runs `gh auth refresh -h github.com -s project` |
| 5 | conflict, nothing written | see below |
| 6 | sensitive content, nothing written | rewrite the text; matched values are never printed |

If GitHub cannot be read, say the remote state is unverified. Don't assume a result, and don't write `gh` calls by hand to replace the tool.

## Sync

`sync` reads the 17 repositories in `BOARD_REPOS` and stops with nothing written if one is missing or archived, or if a read comes back short.
It skips pull requests, wave records, issues already on the board and each `--exclude`.
It holds an issue that breaks a sensitive-content rule, carries the `security` label or was opened by anyone but the owner, and names it by `repo#N` and rule only.
Each card gets Repos, Priority from a P0-P3 label, and the Work Type and Tags options named like its labels; nothing else, and no issue is changed.

- Run the dry run first and show the user its counts, held issues, `unmapped` labels and `noPriority` list.
  Never print a held issue's title or body, even after it is approved.
- Run `--apply` only on the user's yes, and pass `--approve repo#N` only for issues the user names.
- Exit 4 from a rate limit: wait the seconds it names, then rerun the same command; it continues where it stopped.
- The journal (`~/.local/state/tb-qa/sync-journal.log`, outside every repository) records each card's `repo#N`, card id and the time its add started; never edit it by hand.
- The board's "Auto-add sub-issues to project" workflow may add the sub-issues of an added issue: those cards are GitHub's, get no fields, and `--rollback` leaves them.

## Lifecycle checkpoints

| When (shared step) | Run |
|---|---|
| Plan approved (2) | write each spec, then `publish` |
| Build starts (3) | `publish --stage Building` |
| Deployed and verified (5) | add `build`, then `publish --stage "Ready for QA"` |
| Start of every QA conversation or resumed session | `pull` |
| The tester has started | `publish --stage "In QA"` |
| Failure (6) | add `knownIssues`, `publish --stage "Needs Fix"` |
| Freeze answered (5) | append the `qa_verdict` line, then `publish --stage Validated` |
| Before landing (7) | `publish --stage Landing`, then `deps --gate merge`; only then `land-pr.sh` |
| All own PRs merged | add `release.squash`, `publish --stage Merged` |
| Release published | add `release.version`, `publish --stage Released` (closes the issue) |
| Batch dropped | `publish --stage Cancelled` |

`Ready for QA` and `In QA` require a verified build containing each own PR at its current head, and met `qa` dependencies. `CI only` batches skip the build checks.
`Validated` requires a `qa_verdict` approval naming the current build key, and no later remote `fail` or `block` for it.
`Landing` adds `merge` dependencies. `Released` requires a published release containing the merges, and `release` dependencies.

`land-pr.sh` does not check dependencies, so run the two commands in "Before landing" every time.

## Approval

The log line must name the build key that `publish` and `pull` print:

```
qa_verdict: B1 approved <ISO time> build <run id/version> <build key> "<the user's words>"
```

Write it only after the user answers the freeze question.
A remote `/qa pass` is evidence to put in that question. It is not the answer.

## Resuming

1. Read `HANDOFF.md`, the plan and the log in `RUN_DIR`. Earlier runs call waves batches; they are read and continued as they are.
2. `pull`. It finds the issue from the log, or by label and marker if the log lost it.
3. Settle every entry in `conflicts` before any write.
4. Compare `checklist`, `userNotes`, `remoteResults` and `handEdited` with the log, then act on `next`.
5. `deps --apply` if a dependency may have changed.

The newest issue can be missing from GitHub's list for a few seconds after it is created.
A `publish` that finds a recent `qa_creating` line and no issue stops for two minutes.
If the log was also lost in that window, a duplicate is possible: the next `publish` reports two matches. Show them to the user; don't pick one silently.

## Conflicts (exit 5)

- Ticks, notes, added scenarios and text outside the tool's sections are kept without any flag.
- The first publish of a record made before ThreadWave rewrites its headings and its tool-made title; a section someone had edited on it is a conflict like any other.
- A section edited on GitHub **and** changed in the spec is a conflict. Copy the edit into the spec, or pass `--keep-remote <section>`. `--overwrite <section>` replaces it and saves the old text in history.
- A card moved by hand to `Needs Fix`, `Blocked` or `Cancelled` holds the batch. Find out why. `--overwrite stage` releases the hold **only after the user says so**. It never bypasses a remote `fail` or `block`; only a newer `/qa pass` comment for that build does.
- "The spec describes a build that a newer one already replaced" means this session is stale. Read the log and `pull`. Use `--overwrite build` only for a real rollback the user asked for.

## Rebuilds

A new build gets a new key. Old ticks, notes and verdicts move to the issue's history, and approval never carries over.
A tick carries only when all of this holds: `changedFrom` is the previous sha, the platforms are unchanged, every path in `changedPaths` belongs to some scenario, none belongs to this one, and its wording is unchanged.
When in doubt, leave out `changedPaths`; everything is then retested.

Streamer: after restoring or replacing the QA deployment, publish the batch again with `build.retired: true`, so no dependent batch counts it as available. A card in `Ready for QA` or `In QA` then moves back to `Building`.

## Dependencies

Record only a call or field that is actually used, with both PR numbers and the contract. A title or feature name is not evidence.

| `level` | Blocks |
|---|---|
| `advisory` | nothing (flag-gated or degrading compatibility); no native link |
| `qa` | paired QA: the card goes to `Blocked` until met |
| `merge` | `Landing` and `deps --gate merge` |
| `release` | `Released` |

A flag-gated mobile feature is `advisory` or `qa`, not `merge`, unless merging first would break users.

| `condition` | Met when |
|---|---|
| `deployed` | the upstream record shows a verified, still-deployed build holding that PR at its current head, or containing its merge |
| `merged` | that PR is merged |
| `released` | the release tag in `version` is published and contains the merge |

A closed issue or a card in `Done` proves nothing. `issue` must be a batch or availability record created by this tool.
If the two repos would block each other, for example the streamer needing mobile QA before it lands, publish a `kind: "availability"` record for the backend and depend on that.

## Public content

Both repos are public. Write `summary`, `tests`, notes and findings for strangers.
The tool refuses tokens, secret assignments, private hosts, IP addresses, Firebase distribution links, local paths, device identifiers, email addresses and URLs outside a short allowlist.
Its rules are patterns: a clean run is not proof. It checks only what it generates, so text typed on GitHub is not checked.
