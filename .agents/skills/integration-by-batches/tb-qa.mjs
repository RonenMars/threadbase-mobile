#!/usr/bin/env node
// GitHub Projects tracking for integration batches. Reference: github-tracking.md.
// It never merges, never deploys, and never writes a qa_head or qa_verdict line: land-pr.sh
// reading those lines stays the only merge gate.
import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  QaError, REPOS, SCOPES, STAGES, assertPublishable, buildIdentity, getSection, hash, logLines, logVerdict,
  mergeBody, ownPrs, parseChecklist, parseMarker, parseState, parseVerdicts, validateSpec, verifyBuild, withState,
  REPO_INFO, unnumberedTitle, waveId, waveRunId, waveTitle,
} from "./qa-body.mjs";
import { createClient } from "./qa-github.mjs";

export const PROJECT_TITLE = "Threadbase — ThreadWaves";
// A board with an old title is still the board: creating a second one would split the record.
export const LEGACY_PROJECT_TITLES = ["Threadbase — Integration & QA"];
const ACTIVE_QA = ["Ready for QA", "In QA", "Validated", "Landing"];
const HOLD_STAGES = ["Needs Fix", "Blocked", "Cancelled"];
// In STAGES order. Applies to new options only: bootstrap never recolors a board.
const STAGE_COLORS = ["GRAY", "BLUE", "RED", "PURPLE", "YELLOW", "RED", "GREEN", "ORANGE", "PINK", "GREEN", "GRAY"];

const option = (name, color) => ({ name, color, description: "" });
export const FIELDS = [
  { name: "QA Stage", dataType: "SINGLE_SELECT", options: STAGES.map((s, i) => option(s, STAGE_COLORS[i])) },
  { name: "Integration Run", dataType: "TEXT" },
  { name: "Build", dataType: "TEXT" },
  { name: "QA Scope", dataType: "SINGLE_SELECT", options: SCOPES.map((s) => option(s, "GRAY")) },
];

const owned = (owner, repo) => `repo:${owner}/${repo}`;
const openIn = (owner, repo) => `${owned(owner, repo)} -qa-stage:Merged,Released,Cancelled`;
// `legacy` and `legacyFilter` are what an older board gave the same view.
export const views = (owner) => [
  { name: "Wave Pipeline", legacy: "Integration Pipeline", layout: "board", filter: "", columnBy: "QA Stage" },
  { name: "Active Waves", layout: "table", filter: "-qa-stage:Queued,Merged,Released,Cancelled" },
  { name: "Mobile Waves", legacy: "Mobile QA", layout: "table", filter: openIn(owner, "threadbase-mobile") },
  { name: "Streamer Waves", legacy: "Streamer QA", layout: "table", filter: openIn(owner, "threadbase-streamer") },
  { name: "Ready for Validation", legacy: "Ready for Testing", layout: "table", filter: 'qa-stage:"Ready for QA","In QA"' },
  { name: "Blocked Waves", legacy: "Blocked", layout: "table", filter: "qa-stage:Blocked" },
  { name: "Upcoming Waves", legacy: "Release Preview", layout: "table", filter: 'label:"threadwave:preview" -qa-stage:Released,Cancelled', legacyFilter: "label:user-facing -qa-stage:Released,Cancelled" },
  { name: "Wave History", legacy: "History", layout: "table", filter: "qa-stage:Merged,Released,Cancelled" },
];
const VIEW_FIELDS = ["Title", "Repository", "QA Stage", "QA Scope", "Integration Run", "Build"];

// tb-qa is how records are found; the threadwave labels are for people and filters.
const LABELS = [
  ["tb-qa", "5319e7", "Integration batch QA record (managed by tb-qa)"],
  ["threadwave", "5319e7", "A ThreadWave record"],
  ["threadwave:run", "c5b3f0", "A Wave Run"],
  ["threadwave:finding", "d73a4a", "A Wave Finding"],
  ["threadwave:dependency", "fbca04", "A Wave Dependency tracker"],
  ...Object.values(REPO_INFO).map((r) => [r.label, "1d76db", `ThreadWave for ${r.name}`]),
  ["threadwave:cross-repo", "0e7490", "A ThreadWave that spans repositories"],
  ["threadwave:preview", "0e8a16", "Shown in Upcoming Waves: changes something a user will notice"],
];
/** Whether a repository needs the label: another repository's own label is noise there. */
const belongs = (repo, label) => !Object.entries(REPO_INFO).some(([name, r]) => r.label === label && name !== repo);

function waveLabels(spec) {
  const crossRepo = spec.scope === "Paired" || Boolean(spec.dependsOn?.length) || Boolean(spec.prs?.some((p) => p.repo && p.repo !== spec.repo));
  return [
    "tb-qa",
    "threadwave",
    REPO_INFO[spec.repo].label,
    ...(spec.kind === "availability" ? ["threadwave:dependency"] : []),
    ...(crossRepo ? ["threadwave:cross-repo"] : []),
    ...(spec.userFacing ? ["threadwave:preview"] : []),
  ];
}

const DESCRIPTION = "AI-orchestrated integration, cross-repository coordination, quality validation, and release readiness across the Threadbase ecosystem.";
const README = `## ThreadWaves

Sequential integration. Coordinated validation.

See what's next for Threadbase.
Follow upcoming ThreadWaves as new features, improvements, and fixes progress through integration and validation before release.

- **Coming in the next wave:** stages Queued, Building and Blocked.
- **Currently being validated:** stages Ready for QA through Merged. Validated and merged changes are not released yet.
- **Recently shipped:** stage Released only.

Each card is an issue; its body holds the Wave Validation checklist and the Wave Build under test.
The QA Stage field is the status.
No card, checkbox or stage authorizes a merge or a deployment.`;

// The text older bootstraps wrote. --rename replaces it only while it is still exactly this.
const OLD_DESCRIPTION = "Threadbase integration batches and manual QA";
const OLD_README = `Integration batches and manual QA for Threadbase Mobile and Streamer.
Each card is an issue; its body holds the checklist and the build under test.
QA Stage is the status. Ready for QA, Validated, Merged and Released mean different things, and nothing before Released is available to users.
No card, checkbox or stage authorizes a merge.`;

// ---------- project ----------

function findProject(gh) {
  const titles = [PROJECT_TITLE, ...LEGACY_PROJECT_TITLES];
  const found = titles.flatMap((title) => gh.findProjects(title));
  if (found.length > 1) {
    throw new QaError(`${found.length} open projects are titled ${titles.map((t) => `"${t}"`).join(" or ")}; close or rename all but one`, 5);
  }
  return found[0] ?? null;
}

function loadProject(gh) {
  const found = findProject(gh);
  if (!found) throw new QaError(`project "${PROJECT_TITLE}" not found; run: tb-qa.mjs bootstrap`, 1);
  const project = gh.getProject(found.id);
  const field = (name) => {
    const f = project.fields.find((x) => x.name === name);
    if (!f) throw new QaError(`project field "${name}" is missing; run: tb-qa.mjs bootstrap`, 1);
    return f;
  };
  return { ...project, field };
}

function setStageAndFields(gh, project, itemId, values) {
  for (const [name, value] of Object.entries(values)) {
    const field = project.field(name);
    if (field.dataType === "SINGLE_SELECT") {
      const opt = field.options.find((o) => o.name === value);
      if (!opt) throw new QaError(`field "${name}" has no option "${value}"; run: tb-qa.mjs bootstrap`, 1);
      gh.setField(project.id, itemId, field.id, { singleSelectOptionId: opt.id });
    } else gh.setField(project.id, itemId, field.id, { text: value });
  }
}

export function bootstrap(gh, { dryRun = false, rename = false } = {}) {
  const report = { created: [], existing: [], manual: [], warnings: [] };
  let found = findProject(gh);
  if (!found) {
    report.created.push(`project "${PROJECT_TITLE}"`);
    if (dryRun) return { ...report, url: null, note: "dry run: the project does not exist yet, so nothing else was inspected" };
    found = gh.createProject(PROJECT_TITLE);
  } else report.existing.push("project");

  let project = gh.getProject(found.id);
  const act = (what, fn) => {
    report.created.push(what);
    if (!dryRun) fn();
  };
  if (!project.shortDescription && !project.readme) {
    act("description and readme", () => gh.updateProject(project.id, { shortDescription: DESCRIPTION, readme: README }));
  }
  if (LEGACY_PROJECT_TITLES.includes(project.title)) {
    if (!rename) {
      report.warnings.push(`the project is still titled "${project.title}" and is used as is; bootstrap --rename changes its title, description and README on GitHub`);
    } else {
      const untouched = (now, old) => !now || hash(now) === hash(old);
      act(`rename project "${project.title}" to "${PROJECT_TITLE}"`, () =>
        gh.updateProject(project.id, {
          title: PROJECT_TITLE,
          ...(untouched(project.shortDescription, OLD_DESCRIPTION) ? { shortDescription: DESCRIPTION } : {}),
          ...(untouched(project.readme, OLD_README) ? { readme: README } : {}),
        }),
      );
    }
  }
  for (const repo of REPOS) {
    if (project.repositories.includes(`${gh.owner}/${repo}`)) report.existing.push(`link ${repo}`);
    else act(`link ${repo}`, () => gh.linkRepo(project.id, repo));
    for (const [name, color, description] of LABELS.filter(([name]) => belongs(repo, name))) {
      if (!gh.hasLabel(repo, name)) act(`label ${name} in ${repo}`, () => gh.ensureLabel(repo, name, color, description));
    }
  }
  for (const want of FIELDS) {
    const have = project.fields.find((f) => f.name === want.name);
    if (!have) {
      act(`field ${want.name}`, () => gh.createField(project.id, want));
      continue;
    }
    if (have.dataType !== want.dataType) throw new QaError(`field "${want.name}" exists as ${have.dataType}, expected ${want.dataType}; rename it in the UI`, 5);
    const missing = (want.options ?? []).filter((o) => !have.options.some((h) => h.name === o.name));
    if (missing.length) {
      const keep = have.options.map(({ id, name, color, description }) => ({ id, name, color, description: description ?? "" }));
      act(`options ${missing.map((o) => o.name).join(", ")} on ${want.name}`, () => gh.updateFieldOptions(have.id, [...keep, ...missing]));
    } else report.existing.push(`field ${want.name}`);
  }

  if (!dryRun) project = gh.getProject(found.id);
  const dbId = (name) => project.fields.find((f) => f.name === name)?.databaseId;
  const manualView = (v, why) =>
    report.manual.push(
      `View "${v.name}" (${why}): New view > ${v.layout === "board" ? "Board" : "Table"}, rename it, ${v.columnBy ? `View menu > Column by > ${v.columnBy}, ` : ""}set the filter to \`${v.filter || "(none)"}\`, then Save changes.`,
    );
  const findView = (want) => project.views.find((v) => v.name === want.name) ?? project.views.find((v) => v.name === want.legacy);
  for (const want of views(gh.owner)) {
    const have = findView(want);
    if (have) {
      report.existing.push(`view ${want.name}`);
      const input = {};
      const changes = [];
      if (have.name !== want.name) {
        if (rename) {
          input.name = want.name;
          changes.push(`rename view "${have.name}" to "${want.name}"`);
        } else report.manual.push(`View "${have.name}": bootstrap --rename renames it to "${want.name}".`);
      }
      if (have.filter !== want.filter) {
        if (rename && have.filter === want.legacyFilter) {
          input.filter = want.filter;
          changes.push(`filter of view "${want.name}"`);
        } else report.warnings.push(`view "${have.name}" has a different filter than the default \`${want.filter || "(none)"}\`; left as is`);
      }
      if (!changes.length) continue;
      try {
        if (!dryRun) gh.updateView(have.id, input);
        report.created.push(...changes);
      } catch (e) {
        report.manual.push(
          `View "${have.name}": ${input.name ? `rename it to "${want.name}"` : "update it"}${input.filter ? `, set the filter to \`${want.filter}\`` : ""} in the UI (the API refused: ${e.message.slice(0, 160)})`,
        );
      }
      continue;
    }
    report.created.push(`view ${want.name}`);
    if (dryRun) continue;
    try {
      gh.createView(project.number, {
        name: want.name,
        layout: want.layout,
        ...(want.filter ? { filter: want.filter } : {}),
        ...(want.columnBy ? { vertical_group_by: [dbId(want.columnBy)] } : { visible_fields: VIEW_FIELDS.map(dbId).filter(Boolean) }),
      });
    } catch (e) {
      report.created.pop();
      manualView(want, `the API refused: ${e.message.slice(0, 160)}`);
    }
  }
  if (!dryRun) {
    project = gh.getProject(found.id);
    for (const want of views(gh.owner).filter((v) => v.columnBy)) {
      const have = findView(want);
      if (have && !have.columnBy.includes(want.columnBy)) report.manual.push(`View "${have.name}": View menu > Column by > ${want.columnBy}, then Save changes.`);
    }
  }
  if (project.public) report.warnings.push("the project is PUBLIC");
  return { ...report, url: project.url, number: project.number, visibility: project.public ? "public" : "private" };
}

// ---------- batch records ----------

const readLog = (path) => (path ? readFileSync(path, "utf8") : "");

function appendLine(path, line) {
  const log = readLog(path);
  appendFileSync(path, `${log && !log.endsWith("\n") ? "\n" : ""}${line}\n`);
}

// The issue list trails a create by a few seconds (seen live), so a quick retry cannot trust "not listed".
const CREATE_SETTLE_MS = 2 * 60 * 1000;

const sameBatch = (m, spec) => m && m.repo === spec.repo && m.run === spec.run && m.batch === spec.batch;

function locate(gh, spec, log) {
  const ref = logLines(log, "qa_issue", spec.batch).filter((l) => l.includes(`/${spec.repo}#`)).at(-1);
  const number = Number(/#(\d+) /.exec(ref ?? "")?.[1]);
  if (number) {
    const issue = gh.getIssue(spec.repo, number);
    if (!sameBatch(parseMarker(issue.body), spec) || issue.author !== gh.owner) {
      throw new QaError(`the log points at ${spec.repo}#${number}, which is not this batch's record`, 5);
    }
    return issue;
  }
  const matches = gh.listQaIssues(spec.repo).filter((i) => i.author === gh.owner && sameBatch(parseMarker(i.body), spec));
  if (matches.length > 1) {
    throw new QaError(`${matches.length} issues carry this batch's marker (${matches.map((i) => `#${i.number}`).join(", ")}); close the extras and remove their tb-qa label`, 5);
  }
  return matches[0] ?? null;
}

/** Is the prerequisite really met? Card position and issue state are never evidence. */
export function evaluateDep(gh, dep) {
  const result = (satisfied, evidence) => ({ ...dep, satisfied, evidence });
  const upstream = gh.getIssue(dep.repo, dep.issue);
  if (upstream.author !== gh.owner || parseMarker(upstream.body)?.repo !== dep.repo) return result(false, `${dep.repo}#${dep.issue} is not a batch record`);
  if (dep.level === "advisory") return result(true, "advisory only, never blocks");
  const pr = gh.getPull(dep.repo, dep.upstreamPr);
  if (dep.condition === "merged") return result(pr.merged, pr.merged ? `#${pr.number} is merged` : `#${pr.number} is not merged`);
  if (dep.condition === "released") {
    if (!pr.merged) return result(false, `#${pr.number} is not merged`);
    const release = gh.getRelease(dep.repo, dep.version);
    if (!release || release.draft) return result(false, `${dep.version} is not a published release`);
    const inside = gh.contains(dep.repo, pr.mergeCommitSha, dep.version);
    return result(inside, inside ? `${dep.version} contains #${pr.number}` : `${dep.version} does not contain #${pr.number}`);
  }
  const build = parseState(upstream.body)?.build;
  if (!build) return result(false, "no backend build is recorded");
  if (build.retired) return result(false, `build ${build.key} is no longer deployed`);
  if (!build.verified) return result(false, `build ${build.key} has no verified deployment`);
  const inside = build.contains?.find((c) => c.pr === dep.upstreamPr);
  if (inside) {
    return inside.head === pr.headSha
      ? result(true, `verified build ${build.key} contains #${pr.number} at its current head`)
      : result(false, `build ${build.key} has an older head of #${pr.number}`);
  }
  if (pr.merged && gh.contains(dep.repo, pr.mergeCommitSha, build.sha)) return result(true, `verified build ${build.key} includes the merge of #${pr.number}`);
  return result(false, `build ${build.key} does not contain #${pr.number}`);
}

/** Path from `from` back to `to` through blocked-by edges, or null. Adding "to blocked by from" would close it. */
export function findCycle(gh, from, to) {
  const id = (i) => `${i.repo}#${i.number}`;
  const queue = [[from]];
  const seen = new Set();
  while (queue.length) {
    const path = queue.shift();
    const last = path.at(-1);
    if (id(last) === id(to)) return [to, ...path].map(id);
    if (seen.has(id(last))) continue;
    seen.add(id(last));
    if (seen.size > 100) throw new QaError("dependency graph is over 100 issues; cannot rule out a cycle", 5);
    for (const next of gh.listBlockedBy(last.repo, last.number)) {
      if (next.owner === gh.owner) queue.push([...path, next]);
    }
  }
  return null;
}

const unmet = (gh, spec, level) =>
  (spec.dependsOn ?? []).filter((d) => d.level === level).map((d) => evaluateDep(gh, d)).filter((d) => !d.satisfied);

/** Why the batch may not enter a stage. Empty means it may. */
export function stageProblems(gh, spec, stage, { log, key, verdicts }) {
  const why = [];
  const blocked = (level) => why.push(...unmet(gh, spec, level).map((d) => `${level} dependency on ${d.repo}#${d.issue}: ${d.evidence}`));
  const approval = () => {
    if (!logVerdict(log, spec.batch, key).current) why.push(`the log's latest qa_verdict for ${spec.batch} is not an approval naming build ${key ?? "(none)"}`);
    const latest = verdicts.filter((v) => v.key === key).at(-1);
    if (latest && latest.result !== "pass") why.push(`the latest remote result for ${key} is "${latest.result}"`);
  };
  const mergedPrs = () => {
    const prs = ownPrs(spec).map((n) => gh.getPull(spec.repo, n));
    if (!prs.length) why.push("the spec lists no pull request of this repository");
    for (const p of prs) if (!p.merged) why.push(`#${p.number} is not merged`);
    return prs;
  };
  if (stage === "Ready for QA" || stage === "In QA") {
    if (spec.scope !== "CI only") {
      why.push(...verifyBuild(spec).map((m) => `missing ${m}`));
      for (const n of ownPrs(spec)) {
        const inBuild = spec.build?.contains?.find((c) => c.pr === n);
        if (!inBuild) why.push(`build.contains does not list #${n}`);
        else if (gh.getPull(spec.repo, n).headSha !== inBuild.head) why.push(`#${n} has moved since the build`);
      }
    }
    blocked("qa");
  }
  if (stage === "Validated") approval();
  if (stage === "Landing") {
    approval();
    blocked("merge");
  }
  if (stage === "Merged") mergedPrs();
  if (stage === "Released") {
    const version = spec.release?.version;
    const prs = mergedPrs();
    if (!version) why.push("release.version is not set");
    else {
      const release = gh.getRelease(spec.repo, version);
      if (!release || release.draft) why.push(`${version} is not a published release`);
      else for (const p of prs) if (p.merged && !gh.contains(spec.repo, p.mergeCommitSha, version)) why.push(`${version} does not contain #${p.number}`);
    }
    blocked("release");
  }
  return why;
}

function waveNames(spec, number, build) {
  const wave = number ? waveId(spec.repo, number) : null;
  return { wave, waveRun: waveRunId(spec.run), revision: wave && build ? `${wave}/R${build.n}` : null };
}

export function publish(gh, spec, { logPath, stage, project: useProject = true, keepRemote = [], overwrite = [], dryRun = false, now = new Date().toISOString() } = {}) {
  validateSpec(spec);
  if (!logPath) throw new QaError("--log is required: the run log holds the issue reference and any approval", 2);
  if (stage && !STAGES.includes(stage)) throw new QaError(`unknown stage "${stage}"`, 2);
  const log = readLog(logPath);
  const project = useProject ? loadProject(gh) : null;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const issue = locate(gh, spec, log);
    const toolTitle = waveTitle(spec, issue?.number);
    const { verdicts } = parseVerdicts(issue ? gh.listComments(spec.repo, issue.number) : [], gh.owner);
    const prior = issue ? parseState(issue.body) : null;
    const merge = mergeBody({
      remoteBody: issue?.body,
      spec,
      verdictComments: verdicts,
      verdictFor: (key) =>
        logVerdict(log, spec.batch, key).current ? `Approved for build \`${key}\`, as recorded in the run log.\nThis is not a merge record.` : undefined,
      now,
      keepRemote,
      overwrite,
    });
    if (merge.conflicts.length) {
      throw new QaError(
        `conflict, nothing written:\n  ${merge.conflicts.map((c) => `${c.section}${c.test ? ` ${c.test}` : ""}: ${c.reason}`).join("\n  ")}\nUpdate the spec to match, or pass --keep-remote <section> / --overwrite <section>.`,
        5,
        merge.conflicts,
      );
    }

    const item = project && issue ? gh.getItem(project.id, issue.nodeId) : null;
    const current = item?.stage ?? null;
    const last = current ?? prior?.stage?.to ?? null;
    const rebuilt = merge.newBuild && Boolean(prior?.build);
    // A rebuild voids the offer and the approval; a retired deployment voids only the offer to test.
    const stale = (rebuilt && ACTIVE_QA.includes(last)) || (spec.build?.retired && ["Ready for QA", "In QA"].includes(last));
    const target = stage ?? (!issue ? "Queued" : stale ? "Building" : (last ?? "Queued"));
    const movedByHand = Boolean(prior?.stage) && current !== null && current !== prior.stage.to && current !== prior.stage.from;
    // byHand is remembered, or one routine republish would turn the hold into the tool's own stage.
    const heldByHand = HOLD_STAGES.includes(current) && (movedByHand || Boolean(prior?.stage?.byHand && prior.stage.to === current));
    if (heldByHand && target !== current && !overwrite.includes("stage")) {
      throw new QaError(`conflict: the card was moved to "${current}" on GitHub; nothing written. Pass --overwrite stage only after resolving why.`, 5);
    }
    if (stage) {
      const why = stageProblems(gh, spec, stage, { log, key: merge.state.build?.key, verdicts });
      if (why.length) throw new QaError(`cannot enter "${stage}", nothing written:\n  ${why.join("\n  ")}`, 3, why);
    }

    const links = (spec.dependsOn ?? []).filter((d) => d.level !== "advisory");
    const upstreams = links.map((d) => {
      const upstream = gh.getIssue(d.repo, d.issue);
      if (upstream.author !== gh.owner || parseMarker(upstream.body)?.repo !== d.repo) throw new QaError(`${d.repo}#${d.issue} is not a batch record`, 3);
      if (issue) {
        const cycle = findCycle(gh, { repo: d.repo, number: d.issue }, { repo: spec.repo, number: issue.number });
        const already = gh.listBlockedBy(spec.repo, issue.number).some((b) => b.id === upstream.id);
        if (cycle && !already) {
          throw new QaError(`circular dependency, nothing written: ${cycle.join(" <- ")}. Track backend availability in a separate issue (kind "availability").`, 3, cycle);
        }
      }
      return upstream;
    });

    assertPublishable({
      title: toolTitle,
      ...merge.generated,
      tests: (spec.tests ?? []).map((t) => `${t.text} ${t.expected}`).join("\n"),
    });

    if (!(prior?.stage?.to === target && (current === null || current === target))) {
      merge.state.stage = { from: current, to: target, ...(heldByHand && target === current ? { byHand: true } : {}) };
    }
    if (target !== "Blocked") delete merge.state.autoBlocked;
    // The stored hash is of the unnumbered title, so a create whose retitle failed is still ours.
    const titleIsOurs = !issue || [issue.title, unnumberedTitle(issue.title)].some((t) => hash(t) === prior?.title);
    if (titleIsOurs) merge.state.title = hash(waveTitle(spec));
    const body = withState(merge.body, merge.state);
    const summary = { repo: spec.repo, stage: target, build: merge.state.build?.key ?? null, resetTests: merge.resetTests };
    if (dryRun) return { ...summary, ...waveNames(spec, issue?.number, merge.state.build), dryRun: true, issue: issue?.number ?? null, body };

    const labels = waveLabels(spec);
    let saved = issue;
    let action = "unchanged";
    for (const [name, color, description] of LABELS) if (labels.includes(name)) gh.ensureLabel(spec.repo, name, color, description);
    if (!issue) {
      const started = logLines(log, "qa_creating", spec.batch).filter((l) => l.includes(`/${spec.repo} `)).at(-1);
      if (started && Date.parse(now) - Date.parse(started.split(" ").at(-1)) < CREATE_SETTLE_MS) {
        throw new QaError("an issue create was started under two minutes ago and its issue is not listed yet; nothing written. Retry in two minutes.", 5);
      }
      appendLine(logPath, `qa_creating: ${spec.batch} ${gh.owner}/${spec.repo} ${now}`);
      saved = gh.createIssue(spec.repo, { title: toolTitle, body, labels });
      action = "created";
    } else {
      // GitHub has no conditional update: re-read as late as possible and merge again if it moved.
      if (gh.getIssue(spec.repo, issue.number).body !== issue.body) continue;
      const patch = {};
      if (body !== issue.body) patch.body = body;
      if (titleIsOurs && issue.title !== toolTitle) patch.title = toolTitle;
      if (Object.keys(patch).length) {
        saved = gh.updateIssue(spec.repo, issue.number, patch);
        action = "updated";
      }
      const missing = labels.filter((l) => !issue.labels.includes(l));
      if (missing.length) gh.addLabels(spec.repo, issue.number, missing);
    }

    // Record the reference before anything else can fail, so a retry finds this issue.
    const record = (itemId) => {
      const line = `qa_issue: ${spec.batch} ${gh.owner}/${spec.repo}#${saved.number} ${saved.url} item ${itemId}`;
      const previous = logLines(readLog(logPath), "qa_issue", spec.batch).filter((l) => l.includes(`/${spec.repo}#`)).at(-1);
      if (previous !== line && !(itemId === "none" && previous?.includes(`#${saved.number} `))) appendLine(logPath, line);
    };
    record(item?.itemId ?? "none");
    // The number exists only now. If this write fails, the next publish finds the issue and retitles it.
    if (action === "created") saved = gh.updateIssue(spec.repo, saved.number, { title: waveTitle(spec, saved.number) });

    if (upstreams.length) {
      const existing = gh.listBlockedBy(spec.repo, saved.number).map((b) => b.id);
      for (const u of upstreams) if (!existing.includes(u.id)) gh.addBlockedBy(spec.repo, saved.number, u.id);
    }

    let itemId = null;
    if (project) {
      itemId = gh.addItem(project.id, saved.nodeId);
      setStageAndFields(gh, project, itemId, {
        "Integration Run": spec.run,
        Build: merge.state.build?.key ?? "",
        "QA Scope": spec.scope,
        "QA Stage": target,
      });
      record(itemId);
    }
    if (["Released", "Cancelled"].includes(target) && saved.state === "open") {
      gh.updateIssue(spec.repo, saved.number, { state: "closed", state_reason: target === "Released" ? "completed" : "not_planned" });
    }
    return { ...summary, ...waveNames(spec, saved.number, merge.state.build), action, issue: saved.number, url: saved.url, itemId, project: project ? project.url : "not updated (--no-project)" };
  }
  throw new QaError("the issue body keeps changing while publishing; retry when the edits stop", 5);
}

export function dependencies(gh, spec, { logPath, gate, apply = false, project: useProject = true } = {}) {
  validateSpec(spec);
  const log = readLog(logPath);
  const issue = locate(gh, spec, log);
  const native = issue ? gh.listBlockedBy(spec.repo, issue.number) : [];
  const deps = (spec.dependsOn ?? []).map((d) => ({
    ...evaluateDep(gh, d),
    nativeLink: native.some((b) => b.repo === d.repo && b.number === d.issue),
  }));
  const result = { dependencies: deps, native: native.map((b) => `${b.repo}#${b.number} (${b.state})`), stage: null, change: null };

  if (apply) {
    if (!issue) throw new QaError("publish the batch before applying dependency state", 1);
    if (!useProject) throw new QaError("--apply sets the board stage, so it cannot run with --no-project", 2);
    const project = loadProject(gh);
    const item = gh.getItem(project.id, issue.nodeId);
    if (!item) throw new QaError("the issue is not on the project; run publish first", 1);
    const state = parseState(issue.body);
    const waiting = deps.some((d) => d.level === "qa" && !d.satisfied);
    let target = null;
    if (waiting && ["Queued", "Building", "Ready for QA", "In QA"].includes(item.stage)) {
      target = "Blocked";
      state.autoBlocked = item.stage;
    } else if (!waiting && item.stage === "Blocked" && state.autoBlocked) {
      target = state.autoBlocked;
      if (["Ready for QA", "In QA"].includes(target)) {
        const matches = spec.build && buildIdentity(spec.build) === state.build?.identity;
        const why = matches ? stageProblems(gh, spec, "Ready for QA", { log, key: state.build.key, verdicts: [] }) : ["build changed"];
        target = why.length ? "Building" : "Ready for QA";
      }
      delete state.autoBlocked;
    }
    result.stage = item.stage;
    if (target) {
      if (gh.getIssue(spec.repo, issue.number).body !== issue.body) throw new QaError("the issue changed while reading; run again", 5);
      state.stage = { from: item.stage, to: target };
      gh.updateIssue(spec.repo, issue.number, { body: withState(issue.body, state) });
      setStageAndFields(gh, project, item.itemId, { "QA Stage": target });
      result.change = `${item.stage} -> ${target}`;
      result.stage = target;
    }
  }
  if (gate) {
    const failing = deps.filter((d) => d.level === gate && !d.satisfied);
    if (failing.length) {
      throw new QaError(`${gate} gate closed:\n  ${failing.map((d) => `${d.repo}#${d.issue}: ${d.evidence}`).join("\n  ")}`, 3, result);
    }
  }
  return result;
}

function nextStep({ issue, conflicts, deps, latest, approval, stage }) {
  if (!issue) return "No remote record yet: publish the batch.";
  if (conflicts.length) return "Resolve the conflicts before changing anything.";
  if (["Merged", "Released", "Cancelled"].includes(stage)) return `The batch is ${stage}: no QA action. Check the run log for cleanup or redeploy steps.`;
  const waiting = deps.filter((d) => d.level === "qa" && !d.satisfied);
  if (waiting.length) return `Waiting on ${waiting.map((d) => `${d.repo}#${d.issue} (${d.evidence})`).join("; ")}. Run deps --apply.`;
  if (latest?.result === "fail") return "QA failed on the current build: record the findings, fix, rebuild, and publish the new build.";
  if (latest?.result === "block") return "The tester reported a blocker on the current build: clear it first.";
  if (approval.current) return "The log approves this build. Ask before landing; land-pr.sh is the only merge gate.";
  if (latest?.result === "pass") return "A remote pass is recorded. Ask the freeze question with AskUserQuestion; only that answer becomes a qa_verdict line. Nothing may merge yet.";
  if (stage === "Needs Fix") return "Fix the findings, rebuild, and publish the new build.";
  if (["Ready for QA", "In QA", "Validated", "Landing"].includes(stage)) return "Waiting for a manual QA result.";
  return "Build or deploy, verify it, then publish with --stage \"Ready for QA\".";
}

export function pull(gh, spec, { logPath, project: useProject = true } = {}) {
  validateSpec(spec);
  if (!logPath) throw new QaError("--log is required", 2);
  const log = readLog(logPath);
  const issue = locate(gh, spec, log);
  if (!issue) return { issue: null, next: nextStep({ issue: null }) };
  const state = parseState(issue.body);
  if (!state) throw new QaError("the issue has no tb-qa-state comment; restore it from the edit history", 5);
  const key = state.build?.key;
  const { verdicts, ignored } = parseVerdicts(gh.listComments(spec.repo, issue.number), gh.owner);
  const project = useProject ? loadProject(gh) : null;
  const stage = project ? (gh.getItem(project.id, issue.nodeId)?.stage ?? null) : (state.stage?.to ?? null);

  // Dry merge: whatever publish would refuse to overwrite is a conflict now.
  const merge = mergeBody({ remoteBody: issue.body, spec, verdictComments: verdicts, now: "dry-run" });
  const conflicts = merge.conflicts.filter((c) => c.section !== "verdict").map((c) => `${c.section}${c.test ? ` ${c.test}` : ""}: ${c.reason}`);
  const localIdentity = spec.build ? buildIdentity(spec.build) : null;
  const buildState = localIdentity === (state.build?.identity ?? null) ? "same" : state.past?.includes(localIdentity) ? "local spec is behind GitHub" : "local and GitHub builds differ";
  const current = verdicts.filter((v) => v.key === key);
  const latest = current.at(-1);
  const approval = logVerdict(log, spec.batch, key);
  if (approval.current && latest && latest.result !== "pass") conflicts.push(`the log approves ${key} but the latest remote result is "${latest.result}"`);

  const checklist = parseChecklist(getSection(issue.body, "checklist") ?? "").items.map((i) => ({
    id: i.id,
    passed: i.checked,
    carried: Boolean(i.carried),
    notes: i.notes.join("\n").trim(),
  }));
  const deps = (spec.dependsOn ?? []).map((d) => evaluateDep(gh, d));
  const warnings = [];
  if (approval.approved && !approval.current) warnings.push(`the log's approval is not for build ${key}: it does not carry over`);
  if (latest?.result === "pass" && checklist.some((i) => !i.passed)) warnings.push("a remote pass is recorded while some scenarios are unticked");
  if (ignored) warnings.push(`${ignored} comment(s) from other accounts were ignored`);

  const known = readLog(logPath);
  for (const v of verdicts) {
    if (!known.includes(`${v.url}\n`)) appendLine(logPath, `qa_remote: ${spec.batch} ${v.result} ${v.key} ${v.at} ${v.url}`);
  }
  return {
    ...waveNames(spec, issue.number, state.build),
    issue: { number: issue.number, url: issue.url, state: issue.state },
    stage,
    build: { key: key ?? null, local: buildState },
    checklist,
    remoteResults: { current, superseded: verdicts.filter((v) => v.key !== key) },
    handEdited: Object.entries(state.hashes).filter(([n, h]) => {
      const section = getSection(issue.body, n);
      return section !== undefined && hash(section) !== h;
    }).map(([n]) => n),
    userNotes: issue.body.split("## QA notes")[1]?.split("<!--")[0].trim() ?? "",
    dependencies: deps,
    conflicts,
    warnings,
    next: nextStep({ issue, conflicts, deps, latest, approval, stage }),
  };
}

export function report(gh, { run, project: useProject = true } = {}) {
  let items;
  if (useProject) items = gh.listItems(loadProject(gh).id);
  else {
    items = REPOS.flatMap((repo) =>
      gh.listQaIssues(repo).map((i) => {
        const m = parseMarker(i.body);
        const s = m ? parseState(i.body) : null;
        return m && { repo, number: i.number, title: i.title, url: i.url, stage: s?.stage?.to ?? "", run: m.run, build: s?.build?.key ?? "", scope: "" };
      }),
    ).filter(Boolean);
  }
  items = items.filter((i) => !run || i.run === run);
  const byStage = {};
  for (const i of items) (byStage[i.stage || "(no stage)"] ??= []).push(i);
  return { run: run ?? "all", total: items.length, byStage };
}

// ---------- CLI ----------

const USAGE = `usage: node tb-qa.mjs <command>
  bootstrap [--dry-run] [--rename]
  publish --spec <batch.json> --log <run-log.md> [--stage <QA Stage>] [--keep-remote <section>]
          [--overwrite <section|stage|build>] [--no-project] [--dry-run]
  pull    --spec <batch.json> --log <run-log.md> [--no-project]
  deps    --spec <batch.json> [--log <run-log.md>] [--gate qa|merge|release] [--apply]
  report  [--run <id>] [--no-project]
  check   <file>...
exit: 0 ok, 1 error, 2 usage or spec, 3 gate or guard closed, 4 permission, 5 conflict, 6 sensitive content`;

export function main(argv, gh = createClient()) {
  const { values: v, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      spec: { type: "string" },
      log: { type: "string" },
      stage: { type: "string" },
      gate: { type: "string" },
      run: { type: "string" },
      apply: { type: "boolean" },
      "dry-run": { type: "boolean" },
      "no-project": { type: "boolean" },
      rename: { type: "boolean" },
      "keep-remote": { type: "string", multiple: true },
      overwrite: { type: "string", multiple: true },
    },
  });
  const [command, ...files] = positionals;
  const spec = () => {
    if (!v.spec) throw new QaError(`--spec is required\n${USAGE}`, 2);
    return JSON.parse(readFileSync(v.spec, "utf8"));
  };
  const common = { logPath: v.log, project: !v["no-project"] };
  if (v.gate && !["qa", "merge", "release"].includes(v.gate)) throw new QaError("--gate must be qa, merge or release", 2);
  if (command === "bootstrap") return bootstrap(gh, { dryRun: v["dry-run"], rename: v.rename });
  if (command === "publish") {
    return publish(gh, spec(), { ...common, stage: v.stage, dryRun: v["dry-run"], keepRemote: v["keep-remote"], overwrite: v.overwrite });
  }
  if (command === "pull") return pull(gh, spec(), common);
  if (command === "deps") return dependencies(gh, spec(), { ...common, gate: v.gate, apply: v.apply });
  if (command === "report") return report(gh, { run: v.run, ...common });
  if (command === "check" && files.length) {
    assertPublishable(Object.fromEntries(files.map((f) => [f, readFileSync(f, "utf8")])));
    return { clean: files };
  }
  throw new QaError(USAGE, 2);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    console.log(JSON.stringify(main(process.argv.slice(2)), null, 2));
  } catch (e) {
    console.error(e instanceof QaError ? e.message : (e.stack ?? e.message));
    process.exit(e.code && Number.isInteger(e.code) ? e.code : 1);
  }
}
