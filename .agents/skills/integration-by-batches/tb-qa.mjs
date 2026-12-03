#!/usr/bin/env node
// GitHub Projects tracking for integration batches. Reference: github-tracking.md.
// It never merges, never deploys, and never writes a qa_head or qa_verdict line: land-pr.sh
// reading those lines stays the only merge gate.
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  QaError, REPOS, SCOPES, STAGES, assertPublishable, findSensitive, buildIdentity, getSection, hash, logLines, logVerdict,
  mergeBody, ownPrs, parseChecklist, parseMarker, parseState, parseVerdicts, validateSpec, verifyBuild, withState,
  REPO_INFO, unnumberedTitle, waveId, waveRunId, waveTitle,
} from "./qa-body.mjs";
import { createClient } from "./qa-github.mjs";

export const PROJECT_TITLE = "ThreadWave";
// A board with an old title is still the board: creating a second one would split the record.
export const LEGACY_PROJECT_TITLES = ["Threadbase — ThreadWaves", "Threadbase — Integration & QA"];
const ACTIVE_QA = ["Ready for QA", "In QA", "Validated", "Landing"];
const HOLD_STAGES = ["Needs Fix", "Blocked", "Cancelled"];
// In STAGES order. Applies to new options only: bootstrap never recolors a board.
const STAGE_COLORS = ["GRAY", "BLUE", "RED", "PURPLE", "YELLOW", "RED", "GREEN", "ORANGE", "PINK", "GREEN", "GRAY"];

// Every active public repo the Repos field can name; REPOS (mobile, streamer) is only what tb-qa links and labels.
const BOARD_REPOS = ["threadbase", "homebrew-threadbase", ...["agent-types", "ci-dashboard", "core", "electron", "intellij", "marketing", "menubar", "mobile", "multi-agent-orchestration", "relay", "scanner", "streamer", "ui", "vscode", "website"].map((r) => `threadbase-${r}`)];

const option = (name, color) => ({ name, color, description: "" });
export const FIELDS = [
  { name: "QA Stage", dataType: "SINGLE_SELECT", options: STAGES.map((s, i) => option(s, STAGE_COLORS[i])) },
  { name: "Integration Run", dataType: "TEXT" },
  { name: "Build", dataType: "TEXT" },
  { name: "QA Scope", dataType: "SINGLE_SELECT", options: SCOPES.map((s) => option(s, "GRAY")) },
  ...[
    ["Roadmap", "SINGLE_SELECT", ["Now", "Next", "Later"]],
    ["Feature Stage", "SINGLE_SELECT", ["Idea", "Planned", "In Progress", "QA", "Pre-release", "Released", "Cancelled"]],
    ["Priority", "SINGLE_SELECT", ["P0", "P1", "P2", "P3"]],
    ["Repos", "MULTI_SELECT", BOARD_REPOS],
    ["Work Type", "MULTI_SELECT", ["bug", "enhancement", "documentation", "tech-debt", "question"]],
    ["Tags", "MULTI_SELECT", ["ux", "provider", "security", "performance", "observability", "native", "platform", "e2e", "ci", "needs-triage", "ready-for-human", "ready-for-agent"]],
  ].map(([name, dataType, names]) => ({ name, dataType, options: names.map((n) => option(n, "GRAY")) })),
];

const owned = (owner, repo) => `repo:${owner}/${repo}`;
const openIn = (owner, repo) => `${owned(owner, repo)} -qa-stage:Merged,Released,Cancelled`;
const ACTIVE = "-qa-stage:Queued,Merged,Released,Cancelled";
// The board also holds backlog cards. Live records written before the threadwave label carry only tb-qa; a comma means either.
const WAVES = "label:threadwave,tb-qa";
// `legacy` and `legacyFilters` are what an older board gave the same view; --rename replaces only those filters.
export const views = (owner) => [
  { name: "Wave Pipeline", legacy: "Integration Pipeline", layout: "board", filter: WAVES, legacyFilters: [""], columnBy: "QA Stage" },
  { name: "Active Waves", layout: "table", filter: `${WAVES} ${ACTIVE}`, legacyFilters: [ACTIVE] },
  { name: "Mobile Waves", legacy: "Mobile QA", layout: "table", filter: `${WAVES} ${openIn(owner, "threadbase-mobile")}`, legacyFilters: [openIn(owner, "threadbase-mobile")] },
  { name: "Streamer Waves", legacy: "Streamer QA", layout: "table", filter: `${WAVES} ${openIn(owner, "threadbase-streamer")}`, legacyFilters: [openIn(owner, "threadbase-streamer")] },
  { name: "Ready for Validation", legacy: "Ready for Testing", layout: "table", filter: 'qa-stage:"Ready for QA","In QA"' },
  { name: "Blocked Waves", legacy: "Blocked", layout: "table", filter: "qa-stage:Blocked" },
  { name: "Upcoming Waves", legacy: "Release Preview", layout: "table", filter: 'label:"threadwave:preview" -qa-stage:Released,Cancelled', legacyFilters: ["label:user-facing -qa-stage:Released,Cancelled"] },
  { name: "Wave History", legacy: "History", layout: "table", filter: "qa-stage:Merged,Released,Cancelled" },
  { name: "Roadmap", layout: "board", filter: "-no:roadmap", columnBy: "Roadmap", fields: ["Title", "Repos", "Feature Stage", "Priority"] },
  { name: "Features", layout: "board", filter: "-no:feature-stage", columnBy: "Feature Stage", fields: ["Title", "Repos", "Roadmap", "Priority"] },
  { name: "Backlog", layout: "table", filter: "is:open no:roadmap -label:threadwave -label:tb-qa", fields: ["Title", "Repos", "Priority", "Work Type", "Tags"] },
  { name: "Release", layout: "table", filter: "feature-stage:Pre-release,Released", fields: ["Title", "Repos", "Feature Stage", "Roadmap"] },
];
// What a wave table shows; a view with its own `fields` shows those, and the wave board shows GitHub's default.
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

const DESCRIPTION = "Roadmap, features and backlog, plus AI-orchestrated integration, cross-repository coordination, quality validation, and release readiness across the Threadbase ecosystem.";
const README = `## ThreadWave

Sequential integration. Coordinated validation.

See what's next for Threadbase.
Follow the roadmap and the features in flight, and the ThreadWaves that carry new features, improvements, and fixes through integration and validation before release.

- **Roadmap:** planned work in Now, Next and Later.
- **Features:** each feature by its Feature Stage, from Idea to Released.
- **Backlog:** open issues not on the roadmap yet.
- **Release:** features in Pre-release or Released.
- **Coming in the next wave:** stages Queued, Building and Blocked.
- **Currently being validated:** stages Ready for QA through Merged. Validated and merged changes are not released yet.
- **Recently shipped:** stage Released only.

Each wave card is an issue; its body holds the Wave Validation checklist and the Wave Build under test.
The QA Stage field is a wave's status.
No card, checkbox or stage authorizes a merge or a deployment.`;

// The texts earlier bootstraps wrote, newest first. --rename replaces a text only while it is still exactly one of these.
const EARLIER_DESCRIPTIONS = [
  "AI-orchestrated integration, cross-repository coordination, quality validation, and release readiness across the Threadbase ecosystem.",
  "Threadbase integration batches and manual QA",
];
const EARLIER_READMES = [
  `## ThreadWaves

Sequential integration. Coordinated validation.

See what's next for Threadbase.
Follow upcoming ThreadWaves as new features, improvements, and fixes progress through integration and validation before release.

- **Coming in the next wave:** stages Queued, Building and Blocked.
- **Currently being validated:** stages Ready for QA through Merged. Validated and merged changes are not released yet.
- **Recently shipped:** stage Released only.

Each card is an issue; its body holds the Wave Validation checklist and the Wave Build under test.
The QA Stage field is the status.
No card, checkbox or stage authorizes a merge or a deployment.`,
  `Integration batches and manual QA for Threadbase Mobile and Streamer.
Each card is an issue; its body holds the checklist and the build under test.
QA Stage is the status. Ready for QA, Validated, Merged and Released mean different things, and nothing before Released is available to users.
No card, checkbox or stage authorizes a merge.`,
];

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

export function setStageAndFields(gh, project, itemId, values) {
  for (const [name, value] of Object.entries(values)) {
    const field = project.field(name);
    const optionId = (v) => {
      const opt = field.options.find((o) => o.name === v);
      if (!opt) throw new QaError(`field "${name}" has no option "${v}"; run: tb-qa.mjs bootstrap`, 1);
      return opt.id;
    };
    if (field.dataType === "SINGLE_SELECT") gh.setField(project.id, itemId, field.id, { singleSelectOptionId: optionId(value) });
    else if (field.dataType === "MULTI_SELECT") gh.setField(project.id, itemId, field.id, { multiSelectOptionIds: value.map(optionId) });
    else gh.setField(project.id, itemId, field.id, { text: value });
  }
}

const RESERVED_FIELD_NAMES = ["repo", "type"];

/** What stops bootstrap before its first write: a name GitHub refuses, or a field that exists with another type. */
export function fieldProblems(wanted, live) {
  return wanted.flatMap((want) => {
    if (RESERVED_FIELD_NAMES.includes(want.name.toLowerCase())) return [`field "${want.name}" is a name GitHub reserves; choose another`];
    const have = live.find((f) => f.name === want.name);
    return have && have.dataType !== want.dataType ? [`field "${want.name}" exists as ${have.dataType}, expected ${want.dataType}; rename it in the UI`] : [];
  });
}

export function bootstrap(gh, { dryRun = false, rename = false } = {}) {
  const report = { created: [], existing: [], manual: [], warnings: [] };
  let found = findProject(gh);
  let project = found && gh.getProject(found.id);
  const problems = fieldProblems(FIELDS, project?.fields ?? []);
  if (problems.length) throw new QaError(`nothing was changed: ${problems.join("; ")}`, 5);
  if (!found) {
    report.created.push(`project "${PROJECT_TITLE}"`);
    if (dryRun) return { ...report, url: null, note: "dry run: the project does not exist yet, so nothing else was inspected" };
    found = gh.createProject(PROJECT_TITLE);
    project = gh.getProject(found.id);
  } else report.existing.push("project");

  const act = (what, fn) => {
    report.created.push(what);
    if (!dryRun) fn();
  };
  if (!project.shortDescription && !project.readme) {
    act("description and readme", () => gh.updateProject(project.id, { shortDescription: DESCRIPTION, readme: README }));
  }
  const earlier = (now, texts) => !!now && texts.some((old) => hash(now) === hash(old));
  const oldTitle = LEGACY_PROJECT_TITLES.includes(project.title);
  const oldTexts = {
    ...(earlier(project.shortDescription, EARLIER_DESCRIPTIONS) ? { shortDescription: DESCRIPTION } : {}),
    ...(earlier(project.readme, EARLIER_READMES) ? { readme: README } : {}),
  };
  const textNames = Object.keys(oldTexts).map((k) => (k === "readme" ? "README" : "description")).join(" and ");
  if (!rename && oldTitle) {
    report.warnings.push(`the project is still titled "${project.title}" and is used as is; bootstrap --rename changes its title, description and README on GitHub`);
  } else if (!rename && textNames) {
    report.warnings.push(`the project ${textNames} is an earlier text and is kept; bootstrap --rename replaces it on GitHub`);
  } else if (rename && (oldTitle || textNames)) {
    act(oldTitle ? `rename project "${project.title}" to "${PROJECT_TITLE}"` : `update the project ${textNames}`, () =>
      gh.updateProject(project.id, { ...(oldTitle ? { title: PROJECT_TITLE } : {}), ...oldTexts }),
    );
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
    const missing = (want.options ?? []).filter((o) => !have.options.some((h) => h.name === o.name));
    if (missing.length) {
      const keep = have.options.map(({ id, name, color, description }) => ({ id, name, color, description: description ?? "" }));
      act(`options ${missing.map((o) => o.name).join(", ")} on ${want.name}`, () => gh.updateFieldOptions(have.id, [...keep, ...missing], have.dataType));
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
        if (rename && want.legacyFilters?.includes(have.filter)) {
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
        ...(want.columnBy ? { vertical_group_by: [dbId(want.columnBy)] } : {}),
        ...(want.fields || !want.columnBy ? { visible_fields: (want.fields ?? VIEW_FIELDS).map(dbId).filter(Boolean) } : {}),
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

// The board also holds backlog cards; a wave record is labelled tb-qa or threadwave*, or is an owner's issue with the marker.
const isWaveRecord = (gh, i) =>
  i.labels.some((l) => l === "tb-qa" || l.startsWith("threadwave")) || (i.author === gh.owner && Boolean(parseMarker(i.body)));

export function report(gh, { run, project: useProject = true } = {}) {
  let items;
  if (useProject) {
    items = gh
      .listItems(loadProject(gh).id)
      .items.filter((i) => isWaveRecord(gh, i))
      .map(({ repo, number, title, url, stage, run: r, build, scope }) => ({ repo, number, title, url, stage, run: r, build, scope }));
  }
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

// ---------- sync ----------

const ref = (i) => `${i.repo}#${i.number}`;

/** Every open issue of the BOARD_REPOS; fails before writing anything if a repository is gone or a read comes back short. */
function readOpenIssues(gh, warnings) {
  const metas = BOARD_REPOS.map((repo) => {
    const meta = gh.getRepo(repo);
    if (!meta) throw new QaError(`repository ${gh.owner}/${repo} is missing; nothing written`, 1);
    if (meta.archived) throw new QaError(`repository ${gh.owner}/${repo} is archived; nothing written`, 1);
    return meta;
  });
  for (const r of gh.listRepos()) {
    if (/threadbase/i.test(r.name) && !r.archived && !BOARD_REPOS.includes(r.name)) warnings.push(`${r.name} has "threadbase" in its name but is not on sync's list; its issues are not read`);
  }
  return BOARD_REPOS.map((repo, k) => {
    const expected = metas[k].openIssues;
    const open = gh.listOpenIssues(repo);
    if (open.length !== expected) throw new QaError(`${repo}: read ${open.length} open issues and pull requests, GitHub counts ${expected}; nothing written. Rerun.`, 1);
    return [repo, open];
  });
}

/** Why an issue waits for --approve: rule names only, never the matched value. */
const holdRules = (gh, i) => [
  ...findSensitive(`${i.title}\n${i.body}`),
  ...(i.labels.includes("security") ? ["security label"] : []),
  ...(i.author !== gh.owner ? ["author is not the owner"] : []),
];

/** The fields sync sets on a card it adds: the issue's repository, and its labels where an option has the same name. */
function cardFields(project, i, unmapped) {
  const [priorities, workTypes, tags] = ["Priority", "Work Type", "Tags"].map((name) => project.field(name).options.map((o) => o.name));
  const fields = { Repos: [i.repo] };
  const priority = priorities.find((p) => i.labels.includes(p));
  if (priority) fields.Priority = priority;
  const workType = i.labels.filter((l) => workTypes.includes(l));
  if (workType.length) fields["Work Type"] = workType;
  const tag = i.labels.filter((l) => tags.includes(l));
  if (tag.length) fields.Tags = tag;
  // The label stays on the issue; it is only listed.
  for (const l of i.labels) if (![...priorities, ...workTypes, ...tags].includes(l)) (unmapped[l] ??= []).push(ref(i));
  return fields;
}

export const SYNC_JOURNAL = join(homedir(), ".local/state/tb-qa/sync-journal.log");

/** The cards earlier syncs made, by repo#number: when the last add started, its card id, whether its fields were set. */
function readJournal(path) {
  const cards = new Map();
  if (!existsSync(path)) return cards;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const [kind, key, value] = line.split(" ");
    if (kind === "adding:") cards.set(key, { at: value });
    else if (kind === "added:") cards.set(key, { ...cards.get(key), itemId: value });
    else if (kind === "fields:") cards.set(key, { ...cards.get(key), fields: true });
  }
  return cards;
}

function insideRepo(path) {
  for (let dir = dirname(resolve(path)); ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return true;
    if (dir === dirname(dir)) return false;
  }
}

const sleepFor = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Writes a second apart; `stopped` turns a rate limit into a clean stop that says how many were done. */
function pacer(sleep) {
  let writes = 0;
  return {
    step(fn) {
      if (writes) sleep(1000);
      const out = fn();
      writes += 1;
      return out;
    },
    stopped(e) {
      if (!/rate limit/i.test(e.message)) return e;
      const wait = /retry-after:?\s*(\d+)/i.exec(e.message)?.[1] ?? 60;
      return new QaError(`stopped by GitHub's rate limit after ${writes} writes; nothing else was written. Rerun the same command in ${wait} seconds to continue.`, 4);
    },
  };
}

/** Archives the cards sync added that are still on the board, matched by card id. Deletes nothing. */
function rollbackSync(gh, { apply, journal, sleep }) {
  const project = loadProject(gh);
  const listed = new Set(gh.listItems(project.id).items.map((i) => i.id));
  const ours = [...readJournal(journal)].filter(([, j]) => listed.has(j.itemId));
  const result = { dryRun: !apply, project: project.title, archive: ours.map(([key]) => key) };
  if (!apply) return result;
  const pace = pacer(sleep);
  result.archived = [];
  try {
    for (const [key, j] of ours) {
      pace.step(() => gh.archiveItem(project.id, j.itemId));
      appendLine(journal, `archived: ${key} ${j.itemId}`);
      result.archived.push(key);
    }
  } catch (e) {
    throw pace.stopped(e);
  }
  return result;
}

/** Adds open Threadbase issues to the board as cards. A dry run unless `apply`. */
export function sync(gh, { exclude = [], approve = [], apply = false, rollback = false, journal = SYNC_JOURNAL, sleep = sleepFor, now = new Date().toISOString() } = {}) {
  if (rollback) return rollbackSync(gh, { apply, journal, sleep });
  const warnings = [];
  const project = loadProject(gh);
  const carded = new Map(gh.listItems(project.id).items.map((item) => [ref(item), item]));
  const journaled = readJournal(journal);
  const repair = [];
  const counts = {};
  const add = [];
  const held = [];
  for (const [repo, open] of readOpenIssues(gh, warnings)) {
    const c = (counts[repo] = { issues: 0, pulls: 0, waves: 0, carded: 0, excluded: 0, held: 0, add: 0 });
    for (const i of open) {
      if (i.pr) c.pulls += 1;
      else {
        c.issues += 1;
        if (isWaveRecord(gh, i)) c.waves += 1;
        else if (carded.has(ref(i))) {
          c.carded += 1;
          // Only a card this tool added and has not finished: a card added by hand, or finished, is never touched.
          const j = journaled.get(ref(i));
          if (j?.itemId && !j.fields) repair.push({ ...i, item: carded.get(ref(i)) });
        } else if (journaled.get(ref(i))?.itemId || Date.parse(now) - Date.parse(journaled.get(ref(i))?.at) < CREATE_SETTLE_MS) {
          c.carded += 1;
          // The board lists a new card a few seconds late, like the issue list after a create.
          warnings.push(
            Date.parse(now) - Date.parse(journaled.get(ref(i)).at) < CREATE_SETTLE_MS
              ? `${ref(i)}: added under two minutes ago and not listed yet; not added again. Rerun in two minutes.`
              : `${ref(i)}: sync added it before and it is no longer on the board; not added again`,
          );
        } else if (exclude.includes(ref(i))) c.excluded += 1;
        else {
          const rules = holdRules(gh, i);
          if (rules.length && !approve.includes(ref(i))) {
            c.held += 1;
            held.push({ issue: ref(i), rules });
          } else {
            c.add += 1;
            add.push({ ...i, rules });
          }
        }
      }
    }
  }
  const unmapped = {};
  for (const i of add) i.fields = cardFields(project, i, unmapped);
  for (const a of approve) if (!add.some((i) => i.rules.length && ref(i) === a)) warnings.push(`--approve ${a} ignored: it is not a held issue`);
  // An approved issue's title is still held content: it is never printed.
  const result = {
    dryRun: !apply, project: project.title, counts,
    add: add.map((i) => ({ issue: ref(i), ...(i.rules.length ? { approved: true } : { title: i.title }), fields: i.fields })),
    repair: repair.map(ref), held, unmapped, noPriority: add.filter((i) => !i.fields.Priority).map(ref), warnings,
  };
  if (!apply) return result;

  if (insideRepo(journal)) throw new QaError(`the journal ${journal} is inside a git repository; keep it outside every repository`, 2);
  mkdirSync(dirname(journal), { recursive: true });
  appendFileSync(journal, "");
  const pace = pacer(sleep);
  const paced = { setField: (...args) => pace.step(() => gh.setField(...args)) };
  Object.assign(result, { added: [], repaired: [] });
  try {
    for (const i of repair) {
      const have = { Repos: i.item.repos, Priority: i.item.priority, "Work Type": i.item.workType, Tags: i.item.tags };
      const empty = Object.fromEntries(Object.entries(cardFields(project, i, {})).filter(([name]) => !have[name].length));
      setStageAndFields(paced, project, i.item.id, empty);
      appendLine(journal, `fields: ${ref(i)} ${i.item.id}`);
      if (Object.keys(empty).length) result.repaired.push({ issue: ref(i), fields: Object.keys(empty) });
    }
    for (const i of add) {
      appendLine(journal, `adding: ${ref(i)} ${now}`);
      const itemId = pace.step(() => gh.addItem(project.id, i.nodeId));
      appendLine(journal, `added: ${ref(i)} ${itemId}`);
      setStageAndFields(paced, project, itemId, i.fields);
      appendLine(journal, `fields: ${ref(i)} ${itemId}`);
      result.added.push(ref(i));
    }
  } catch (e) {
    throw pace.stopped(e);
  }
  return result;
}

// ---------- CLI ----------

const USAGE = `usage: node tb-qa.mjs <command>
  bootstrap [--dry-run] [--rename]
  publish --spec <batch.json> --log <run-log.md> [--stage <QA Stage>] [--keep-remote <section>]
          [--overwrite <section|stage|build>] [--no-project] [--dry-run]
  pull    --spec <batch.json> --log <run-log.md> [--no-project]
  deps    --spec <batch.json> [--log <run-log.md>] [--gate qa|merge|release] [--apply]
  report  [--run <id>] [--no-project]
  sync    [--exclude <repo#N>]... [--approve <repo#N>]... [--journal <path>] [--apply]
          --rollback [--journal <path>] [--apply]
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
      exclude: { type: "string", multiple: true },
      approve: { type: "string", multiple: true },
      journal: { type: "string" },
      rollback: { type: "boolean" },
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
  if (command === "sync") return sync(gh, { exclude: v.exclude, approve: v.approve, apply: v.apply, rollback: v.rollback, journal: v.journal ?? SYNC_JOURNAL });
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
