// Pure logic for batch QA issues: render, parse, three-way merge, build identity, sanitizing.
// No I/O here. The issue body is the remote QA record; see github-tracking.md.
import { createHash } from "node:crypto";

export const STAGES = [
  "Queued", "Building", "Blocked", "Ready for QA", "In QA", "Needs Fix",
  "Validated", "Landing", "Merged", "Released", "Cancelled",
];
export const SCOPES = ["CI only", "Device", "Streamer", "Paired"];
export const LEVELS = ["advisory", "qa", "merge", "release"];
export const CONDITIONS = ["deployed", "merged", "released"];
// A new component repository is one entry here.
export const REPO_INFO = {
  "threadbase-mobile": { code: "M", name: "Mobile", label: "threadwave:mobile" },
  "threadbase-streamer": { code: "S", name: "Streamer", label: "threadwave:streamer" },
};
export const REPOS = Object.keys(REPO_INFO);

// ---------- ThreadWave names (threadwave.md) ----------
// Display only: markers, state, run-log lines, field names and build keys keep their tb-qa forms.

// GitHub's issue number is the allocator: atomic, stable across retries, never counted by us.
export const waveId = (repo, number) => `TW-${REPO_INFO[repo].code}${number}`;
export const waveRunId = (run) => (run.startsWith("WR-") ? run : `WR-${run}`);
/** Without a number: the title an issue is created with, before GitHub has assigned one. */
export const waveTitle = (spec, number) =>
  `[${number ? waveId(spec.repo, number) : "TW"}] ${spec.kind === "availability" ? "Dependency" : REPO_INFO[spec.repo].name} — ${spec.title}`;
export const unnumberedTitle = (title) => title.replace(/^\[TW-[A-Z]\d+\]/, "[TW]");

export class QaError extends Error {
  constructor(message, code = 1, details) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

const sha1 = (s) => createHash("sha1").update(s).digest("hex").slice(0, 16);
const norm = (s) => s.replace(/\r\n/g, "\n").replace(/[ \t]+$/gm, "").trim();
export const hash = (s) => sha1(norm(s));
const oneLine = (s) => String(s ?? "").replace(/\s*\r?\n\s*/g, " ").trim();
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

// ---------- spec ----------

export function validateSpec(spec) {
  const bad = (m) => {
    throw new QaError(`invalid spec: ${m}`, 2);
  };
  if (!REPOS.includes(spec.repo)) bad(`repo must be one of ${REPOS.join(", ")}`);
  if (!ID.test(spec.run ?? "")) bad("run must be letters, digits, dot, dash or underscore");
  if (!ID.test(spec.batch ?? "")) bad("batch must be letters, digits, dot, dash or underscore");
  if (!["batch", "availability"].includes(spec.kind ?? "batch")) bad("kind must be batch or availability");
  if (!spec.title || !spec.summary) bad("title and summary are required");
  if (!SCOPES.includes(spec.scope)) bad(`scope must be one of ${SCOPES.join(", ")}`);
  const ids = new Set();
  for (const t of spec.tests ?? []) {
    if (!ID.test(t.id ?? "")) bad("every test needs a stable id");
    if (ids.has(t.id)) bad(`duplicate test id ${t.id}`);
    ids.add(t.id);
    if (!t.text || !t.expected) bad(`test ${t.id} needs text and expected`);
  }
  for (const d of spec.dependsOn ?? []) {
    if (!REPOS.includes(d.repo)) bad("dependency repo is unknown");
    if (!Number.isInteger(d.issue)) bad("dependency needs the blocking issue number");
    if (!LEVELS.includes(d.level)) bad(`dependency level must be one of ${LEVELS.join(", ")}`);
    if (!d.contract) bad("dependency needs the precise technical contract");
    if (!Number.isInteger(d.localPr) || !Number.isInteger(d.upstreamPr)) bad("dependency needs localPr and upstreamPr");
    if (d.level !== "advisory" && !CONDITIONS.includes(d.condition)) bad(`dependency condition must be one of ${CONDITIONS.join(", ")}`);
    if (d.condition === "released" && !d.version) bad("a released condition needs the release tag in version");
  }
  for (const p of spec.prs ?? []) {
    if (!Number.isInteger(p.number)) bad("every prs entry needs a number");
    if (p.repo && !REPOS.includes(p.repo)) bad("prs repo is unknown");
  }
  const b = spec.build;
  if (b) {
    if (!/^[0-9a-f]{40}$/.test(b.sha ?? "")) bad("build.sha must be the full 40-character commit sha");
    if (b.target !== undefined && !["local", "demo"].includes(b.target)) bad('build.target must be "local" or "demo" (never a hostname)');
    for (const c of b.contains ?? []) {
      if (!Number.isInteger(c.pr) || !/^[0-9a-f]{40}$/.test(c.head ?? "")) bad("build.contains entries need pr and a full head sha");
    }
  }
  // A comment opener in spec text would break the section markers.
  if (JSON.stringify(spec).includes("<!--") || JSON.stringify(spec).includes("-->")) bad("spec text must not contain HTML comment markers");
  return spec;
}

// ---------- marker and state ----------

export const marker = ({ repo, run, batch, kind }) =>
  `<!-- tb-qa:repo=${repo};run=${run};batch=${batch}${kind === "availability" ? ";kind=availability" : ""} -->`;

export function parseMarker(body) {
  const m = /<!-- tb-qa:repo=([^;\s]+);run=([^;\s]+);batch=([^;\s]+?)(?:;kind=(\w+))? -->/.exec(body ?? "");
  return m ? { repo: m[1], run: m[2], batch: m[3], kind: m[4] ?? "batch" } : null;
}

const STATE_RE = /<!-- tb-qa-state:(\{.*\}) -->/;
export function parseState(body) {
  const m = STATE_RE.exec(body ?? "");
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch {
    throw new QaError("the issue's tb-qa-state comment is not valid JSON; restore it from the issue's edit history", 5);
  }
}
const stateComment = (state) => `<!-- tb-qa-state:${JSON.stringify(state).replace(/>/g, "\\u003e")} -->`;
export const withState = (body, state) =>
  STATE_RE.test(body) ? body.replace(STATE_RE, () => stateComment(state)) : `${body.trimEnd()}\n\n${stateComment(state)}\n`;

// ---------- sections ----------

const begin = (n) => `<!-- tb-qa:begin ${n} -->`;
const end = (n) => `<!-- tb-qa:end ${n} -->`;
const sectionRe = (n) => new RegExp(`${begin(n)}\\n?([\\s\\S]*?)\\n?${end(n)}`);

export function getSection(body, name) {
  const m = sectionRe(name).exec(body.replace(/\r\n/g, "\n"));
  return m ? m[1] : undefined;
}
const wrap = (name, content) => `${begin(name)}\n${content}\n${end(name)}`;
const setSection = (body, name, content) => body.replace(sectionRe(name), () => wrap(name, content));

// ---------- checklist ----------

const ITEM_RE = /^- \[([ xX])\] `([^`]+)` (.*)$/;
const CARRIED_RE = / _\(carried from `[^`]+`, not retested\)_$/;

/** Items keep every following line (the user's notes) until the next item. */
export function parseChecklist(content = "") {
  const head = [];
  const items = [];
  for (const line of content.replace(/\r\n/g, "\n").split("\n")) {
    const m = ITEM_RE.exec(line);
    if (m) {
      const carried = CARRIED_RE.exec(m[3])?.[0] ?? "";
      items.push({ id: m[2], checked: m[1] !== " ", text: m[3].replace(CARRIED_RE, ""), carried, notes: [] });
    } else if (items.length) items[items.length - 1].notes.push(line);
    else head.push(line);
  }
  for (const i of items) while (i.notes.length && !i.notes.at(-1).trim()) i.notes.pop();
  return { head, items };
}

const itemLine = (i) => `- [${i.checked ? "x" : " "}] \`${i.id}\` ${i.text}${i.carried}`;
const testText = (t) => `${oneLine(t.text)} **Expected:** ${oneLine(t.expected)}`;

const pathHit = (patterns, path) =>
  (patterns ?? []).some((p) => path === p || path.startsWith(p.endsWith("/") ? p : `${p}/`));

/**
 * A result survives a rebuild only when the change is provably elsewhere: the diff starts at the
 * previous build, every changed path belongs to some test, and none belongs to this one.
 */
export function canCarry(test, spec, previousBuild) {
  const b = spec.build;
  if (!previousBuild || b.changedFrom !== previousBuild.sha || !Array.isArray(b.changedPaths)) return false;
  if (previousBuild.platforms !== platformsOf(b)) return false;
  if (!test.paths?.length) return false;
  if (!b.changedPaths.every((p) => (spec.tests ?? []).some((t) => pathHit(t.paths, p)))) return false;
  return !b.changedPaths.some((p) => pathHit(test.paths, p));
}

// ---------- build identity and verification ----------

export const ownPrs = (spec) => (spec.prs ?? []).filter((p) => !p.repo || p.repo === spec.repo).map((p) => p.number);

const platformsOf = (b) => (b.artifacts ?? []).map((a) => a.platform).sort().join(",") || b.target || "";

export function buildIdentity(b) {
  const artifacts = (b.artifacts ?? [])
    .map((a) => [a.platform, a.appVersion, String(a.buildNumber), String(a.workflowRunId), a.firebaseReleaseId])
    .sort((x, y) => String(x[0]).localeCompare(String(y[0])));
  return sha1(JSON.stringify([b.sha, b.qaTag ?? "", artifacts, b.version ?? "", b.target ?? "", b.checkpoint ?? ""]));
}

/** What must be on record before a build may be offered for manual QA. */
export function verifyBuild(spec) {
  const b = spec.build;
  const missing = [];
  if (!b) return ["no build recorded"];
  const need = (ok, what) => ok || missing.push(what);
  if (spec.repo === "threadbase-mobile") {
    need(b.qaTag, "build.qaTag");
    need(b.artifacts?.length, "build.artifacts (one per platform)");
    for (const a of b.artifacts ?? []) {
      need(["ios", "android"].includes(a.platform), "artifact platform ios or android");
      for (const k of ["appVersion", "buildNumber", "workflowRunId", "firebaseReleaseId"]) need(a[k], `artifact ${a.platform} ${k}`);
      // The evidence is the line the Firebase releases API listing printed, so it names both.
      need(
        a.verification?.includes(a.firebaseReleaseId) && a.verification.includes(String(a.buildNumber)),
        `artifact ${a.platform} verification (the Firebase release-list line naming the release id and build number)`,
      );
    }
  } else {
    for (const k of ["version", "target", "checkpoint"]) need(b[k], `build.${k}`);
    const v = b.verification ?? {};
    need(v.healthVersion && v.healthVersion === b.version, "verification.healthVersion equal to build.version");
    need(v.dirty === false, "verification.dirty false");
    need(b.target !== "local" || b.version?.includes(b.sha.slice(0, 7)), "a local build.version that names the commit sha");
    need(!b.retired, "a build that is still deployed (this one is retired)");
  }
  return missing;
}

// ---------- rendering ----------

const bullets = (list, empty) => (list?.length ? list.map((x) => `- ${oneLine(x)}`).join("\n") : empty);
const prRef = (spec, p) => (p.repo && p.repo !== spec.repo ? `RonenMars/${p.repo}#${p.number}` : `#${p.number}`);

function renderBuild(spec, key) {
  const b = spec.build;
  if (!b) return "## Wave Build under test\n\nNo build yet.";
  const rows = [`- Build key: \`${key}\` (Wave Revision R${key.split("-r")[1]})`, `- Commit: \`${b.sha}\``];
  if (b.qaTag) rows.push(`- QA tag: \`${oneLine(b.qaTag)}\``);
  for (const a of b.artifacts ?? []) {
    rows.push(`- ${a.platform}: version ${a.appVersion} (${a.buildNumber}), workflow run ${a.workflowRunId}, Firebase release \`${a.firebaseReleaseId}\`, ${a.verification ? "release verified" : "release NOT verified"}`);
  }
  if (b.version) rows.push(`- Deployed version: \`${oneLine(b.version)}\``);
  if (b.target) rows.push(`- Target: ${b.target === "demo" ? "demo app" : "local service"}`);
  if (b.checkpoint) rows.push(`- Deployment checkpoint: ${oneLine(b.checkpoint)}`);
  if (b.verification && spec.repo === "threadbase-streamer") {
    rows.push(`- Verification: reported version \`${oneLine(b.verification.healthVersion)}\`, dirty ${b.verification.dirty}${b.verification.notes ? `, ${oneLine(b.verification.notes)}` : ""}`);
  }
  if (b.retired) rows.push("- **Retired:** this build is no longer deployed.");
  for (const c of b.contains ?? []) rows.push(`- Contains #${c.pr} at \`${c.head}\``);
  return `## Wave Build under test\n\n${rows.join("\n")}`;
}

function renderDeps(spec) {
  const rows = (spec.dependsOn ?? []).map(
    (d) =>
      `- **${d.level}**${d.condition ? ` (needs: ${d.condition}${d.version ? ` in ${d.version}` : ""})` : ""}: #${d.localPr} depends on RonenMars/${d.repo}#${d.upstreamPr}, tracked by RonenMars/${d.repo}#${d.issue}. Contract: ${oneLine(d.contract)}`,
  );
  return `## Wave Dependencies\n\n${rows.join("\n") || "None."}`;
}

export function renderSections(spec, key, verdictLine) {
  const rel = spec.release;
  return {
    overview: [
      `Wave Run \`${waveRunId(spec.run)}\` · batch \`${spec.batch}\`${spec.kind === "availability" ? " · availability tracker" : ""}`,
      "",
      "## Summary",
      "",
      spec.summary.trim(),
      "",
      "_Status is the QA Stage on the project board. Validated or merged is not released, and nothing here promises a release date._",
      "",
      "## Pull requests",
      "",
      (spec.prs ?? []).map((p) => `- ${prRef(spec, p)}${p.note ? ` ${oneLine(p.note)}` : ""}`).join("\n") || "None.",
      "",
      "## QA scope",
      "",
      spec.scope,
    ].join("\n"),
    build: renderBuild(spec, key),
    validation: `## Automated validation\n\n${bullets(spec.validation, "Not run yet.")}`,
    dependencies: renderDeps(spec),
    findings: `## Wave Findings and known issues\n\n${bullets(spec.knownIssues, "None recorded.")}`,
    verdict: `## Wave Verdict\n\n${
      verdictLine ??
      (key
        ? `Pending for build \`${key}\`.\n\nTo record a result from your phone, comment \`/qa pass ${key}\`, \`/qa fail ${key} T1 what happened\` or \`/qa block ${key} why\`.\nA result is not permission to merge.`
        : "Pending: there is no build yet.")
    }`,
    release: `## Merge and release\n\n${
      rel ? bullets([...(rel.squash ?? []).map((s) => `#${s.pr} merged as \`${s.sha}\``), ...(rel.version ? [`Released in ${rel.version}`] : [])], "Not merged.") : "Not merged."
    }`,
  };
}

const checklistHead = (key) => [
  `## Wave Validation${key ? ` — build \`${key}\`` : ""}`,
  "",
  "Tick a box when the scenario passed on this build. Notes go on indented lines under it.",
  "",
];

// Records written before ThreadWave say "Manual QA checklist".
const CHECKLIST_HEADING = /^## (?:Wave Validation|Manual QA checklist)/;

const ORDER = ["overview", "build", "validation", "checklist", "dependencies", "findings", "verdict", "release", "history"];
const NOTES = "## QA notes\n\nYour space. The tooling never edits anything outside its marked sections.\n";

// ---------- merge ----------

/**
 * Three-way merge of the tool's sections into the current remote body.
 * base = the hashes the tool stored when it last wrote; remote = the body now; next = the new render.
 * Returns {body, state, conflicts, resetTests, newBuild}. Throws nothing on conflict: the caller
 * must not write when conflicts is non-empty.
 */
export function mergeBody({ remoteBody, spec, verdictFor, verdictComments = [], now, keepRemote = [], overwrite = [] }) {
  const fresh = !remoteBody;
  const prior = fresh ? null : parseState(remoteBody);
  if (!fresh && !prior) throw new QaError("the issue has a batch marker but no tb-qa-state comment; restore it from the edit history", 5);

  const state = { v: 1, hashes: {}, tests: {}, ...structuredClone(prior ?? {}) };
  const history = [];
  const conflicts = [];

  // Build identity decides which results are still about the thing under test.
  let newBuild = false;
  const previous = state.build;
  if (spec.build) {
    const identity = buildIdentity(spec.build);
    newBuild = previous?.identity !== identity;
    const n = newBuild ? (previous?.n ?? 0) + 1 : previous.n;
    // Another session may have published a later build: never roll the record back silently.
    if (newBuild && state.past?.includes(identity) && !overwrite.includes("build")) {
      conflicts.push({ section: "build", reason: "the spec describes a build that a newer one already replaced" });
    }
    if (newBuild && previous) state.past = [...(state.past ?? []), previous.identity];
    state.build = {
      identity,
      n,
      key: `${spec.build.sha.slice(0, 7)}-r${n}`,
      sha: spec.build.sha,
      platforms: platformsOf(spec.build),
      contains: spec.build.contains ?? [],
      verified: verifyBuild(spec).length === 0,
      retired: Boolean(spec.build.retired),
    };
  } else if (previous) {
    conflicts.push({ section: "build", reason: "the issue records a build but the spec has none" });
  }
  const key = state.build?.key;
  const rebuilt = newBuild && Boolean(previous);

  const sections = renderSections(spec, key, verdictFor?.(key));
  const out = {};

  for (const [name, next] of Object.entries(sections)) {
    const remote = fresh ? undefined : getSection(remoteBody, name);
    const base = state.hashes[name];
    if (fresh || (remote === undefined && base === undefined)) {
      out[name] = next;
      state.hashes[name] = hash(next);
    } else if (remote !== undefined && (hash(remote) === base || hash(remote) === hash(next))) {
      out[name] = next;
      state.hashes[name] = hash(next);
    } else if (keepRemote.includes(name) && remote !== undefined) {
      out[name] = remote;
      state.hashes[name] = hash(next);
    } else if (overwrite.includes(name)) {
      if (remote !== undefined) history.push(`**${now}** replaced a hand-edited \`${name}\` section. Previous text:\n\n${remote.replace(/^/gm, "> ")}`);
      out[name] = next;
      state.hashes[name] = hash(next);
    } else if (remote !== undefined && hash(next) === base) {
      out[name] = remote; // only the user changed it
    } else {
      conflicts.push({ section: name, reason: remote === undefined ? "removed on GitHub" : "edited on GitHub and changed locally" });
    }
  }

  // Checklist: merged item by item, so ticks and notes never count as a conflict.
  const remoteList = parseChecklist(fresh ? "" : getSection(remoteBody, "checklist") ?? "");
  if (!fresh && getSection(remoteBody, "checklist") === undefined && Object.keys(state.tests).length) {
    conflicts.push({ section: "checklist", reason: "removed on GitHub" });
  }
  const byId = new Map(remoteList.items.map((i) => [i.id, i]));
  if (byId.size !== remoteList.items.length) conflicts.push({ section: "checklist", reason: "duplicate test ids on GitHub" });

  if (rebuilt) {
    const results = remoteList.items.map((i) => [itemLine(i), ...i.notes].join("\n")).join("\n") || "No scenarios.";
    const verdicts = verdictComments
      .filter((v) => v.key === previous.key)
      .map((v) => `- remote verdict: ${v.result}${v.note ? `, ${v.note}` : ""} (${v.at})`);
    const oldVerdict = getSection(remoteBody, "verdict")?.replace(/^## (?:Wave Verdict|Final verdict)\s*/, "") ?? "";
    history.push(
      `**${now}** results for build \`${previous.key}\` (commit \`${previous.sha}\`), superseded by \`${key}\`.\n\n${results}\n${verdicts.length ? `\n${verdicts.join("\n")}\n` : ""}\nVerdict at that time:\n\n${oldVerdict.replace(/^/gm, "> ")}`,
    );
  }

  const items = [];
  const resetTests = [];
  const tests = {};
  for (const t of spec.tests ?? []) {
    const text = testText(t);
    const old = byId.get(t.id);
    const base = state.tests[t.id];
    const redefined = base !== undefined && hash(text) !== base;
    if (old && base !== undefined && hash(old.text) !== base && redefined && hash(old.text) !== hash(text)) {
      conflicts.push({ section: "checklist", test: t.id, reason: "wording edited on GitHub and changed locally" });
    }
    const item = {
      id: t.id,
      text: old && !redefined && base !== undefined ? old.text : text,
      checked: old?.checked ?? false,
      carried: old?.carried ?? "",
      notes: old?.notes ?? [],
    };
    if (rebuilt) {
      const keep = item.checked && !redefined && canCarry(t, spec, previous);
      if (item.checked && !keep) resetTests.push(t.id);
      item.checked = keep;
      item.carried = keep ? ` _(carried from \`${previous.key}\`, not retested)_` : "";
      item.notes = []; // archived with the old build's results
    } else if (redefined && item.checked) {
      history.push(`**${now}** \`${t.id}\` was redefined, so its tick was cleared. Previous: ${old.text}`);
      resetTests.push(t.id);
      item.checked = false;
      item.carried = "";
    }
    items.push(item);
    tests[t.id] = hash(text);
  }
  for (const old of remoteList.items) {
    if (tests[old.id]) continue;
    if (state.tests[old.id] === undefined) items.push(old); // added by hand on GitHub
    else if (!rebuilt && (old.checked || old.notes.length)) {
      conflicts.push({ section: "checklist", test: old.id, reason: "has a result or notes but is no longer in the spec" });
    }
  }
  state.tests = tests;
  const lines = items.flatMap((i) => [itemLine(i), ...i.notes]);
  // Lines the user added above the first item are kept.
  const oldHead = remoteList.head.filter((l) => l.trim() && !checklistHead(previous?.key).includes(l) && !CHECKLIST_HEADING.test(l) && l !== "No manual scenarios.");
  out.checklist = [...checklistHead(key), ...(oldHead.length ? [...oldHead, ""] : []), lines.join("\n") || "No manual scenarios."].join("\n");

  // History is append-only: whatever is on GitHub stays, new entries go after it.
  const oldHistory = fresh ? undefined : getSection(remoteBody, "history");
  const entries = history.map((h) => `\n${h}\n`).join("");
  const baseHistory = oldHistory ?? "<details><summary>Wave History</summary>\n\n</details>";
  out.history = entries ? baseHistory.replace(/<\/details>\s*$/, () => `${entries}\n</details>`) : baseHistory;
  if (entries && !out.history.includes(entries.trim())) out.history = `${baseHistory}\n${entries}`;

  state.deps = (spec.dependsOn ?? []).map(({ repo, issue, level, condition, version, localPr, upstreamPr }) => ({ repo, issue, level, condition, version, localPr, upstreamPr }));

  let body;
  if (fresh) {
    body = `${marker(spec)}\n\n${ORDER.map((n) => wrap(n, out[n])).join("\n\n")}\n\n${NOTES}`;
  } else {
    body = remoteBody.replace(/\r\n/g, "\n");
    for (const name of ORDER) {
      if (out[name] === undefined) continue;
      if (getSection(body, name) === undefined) body = `${body.trimEnd()}\n\n${wrap(name, out[name])}\n`;
      else body = setSection(body, name, out[name]);
    }
  }
  return { body: withState(body, state), state, conflicts, resetTests, newBuild, generated: sections };
}

// ---------- remote verdicts ----------

const VERDICT_RE = /^\s*\/qa\s+(pass|fail|block)\s+`?([0-9a-f]{7}-r\d+)`?[ \t]*(.*)$/gim;

/** Only the repo owner's comments count. The repos are public: anyone can comment. */
export function parseVerdicts(comments, owner) {
  const verdicts = [];
  let ignored = 0;
  for (const c of comments) {
    const mine = c.author === owner && c.association === "OWNER";
    if (!mine) {
      ignored += 1;
      continue;
    }
    for (const m of c.body.replace(/\r\n/g, "\n").matchAll(VERDICT_RE)) {
      verdicts.push({ result: m[1].toLowerCase(), key: m[2], note: m[3].trim(), at: c.createdAt, url: c.url });
    }
  }
  return { verdicts, ignored };
}

export const logLines = (log, kind, batch) =>
  log.split("\n").filter((l) => l.startsWith(`${kind}: ${batch} `));

/** The batch's latest verdict line, and whether it is an approval naming the current build key. */
export function logVerdict(log, batch, key) {
  const line = logLines(log, "qa_verdict", batch).at(-1);
  const approved = Boolean(line?.startsWith(`qa_verdict: ${batch} approved`));
  // (?!\d): build r1 must not match r10.
  return { line, approved, current: approved && Boolean(key) && new RegExp(`${key}(?!\\d)`).test(line) };
}

// ---------- sanitizing ----------

const SAFE_HOSTS = new Set(["github.com", "docs.github.com", "threadbase.sh", "www.threadbase.sh"]);
const RULES = [
  ["token", /\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_\w{20,}|sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|xox[abpr]-[\w-]{10,}|AKIA[0-9A-Z]{16}|(?:tb|pt)_[0-9a-f]{32})/],
  ["token", /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}|\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY/],
  ["secret assignment", /\b(?:api[_-]?key|token|secret|password)\b\s*[:=]\s*["']?[A-Za-z0-9._~+/-]{12,}/i],
  ["opaque credential", /\b(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{43,}\b/],
  ["private host", /\b[\w-]+(?:\.[\w-]+)*\.(?:local|lan|internal|ts\.net|trycloudflare\.com|ngrok\.(?:io|app|dev)|ngrok-free\.(?:app|dev)|fly\.dev|firebaseapp\.com|web\.app)\b(?!\.\w)/i],
  ["Firebase distribution", /appdistribution\.(?:firebase|googleapis)|firebaseappdistribution|\b1:\d{6,}:(?:ios|android|web):[0-9a-f]{6,}/i],
  ["IP address", /\b(?:\d{1,3}\.){3}\d{1,3}\b|\b(?:[0-9a-f]{1,4}:){4,}[0-9a-f]{1,4}\b|\b(?:fe80|fd[0-9a-f]{2}):[0-9a-f:]+/i],
  ["local path", /\/Users\/|\/home\/[\w.-]+|\/private\/(?:tmp|var)\/|\/var\/folders\/|[A-Z]:\\Users\\|(?<![\w])~\//],
  ["device identifier", /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b[0-9a-f]{8}-[0-9a-f]{16}\b|\badb\s+-s\s+\S+|Expo(?:nent)?PushToken\[/i],
  ["email address", /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}\b/],
];

/** Names of the rules the text breaks. The matched value is never returned, so it cannot be printed. */
export function findSensitive(text) {
  const hits = new Set();
  for (const [name, re] of RULES) if (re.test(text)) hits.add(name);
  for (const m of text.matchAll(/\b[a-z][a-z0-9+.-]*:\/\/[^\s)\]>`"']+/gi)) {
    let host = "";
    try {
      host = new URL(m[0]).hostname;
    } catch {}
    if (!SAFE_HOSTS.has(host)) hits.add("URL outside the public allowlist");
  }
  return [...hits];
}

export function assertPublishable(parts) {
  const problems = Object.entries(parts).flatMap(([where, text]) => findSensitive(String(text ?? "")).map((rule) => `${where}: ${rule}`));
  if (problems.length) {
    throw new QaError(`refusing to publish, sensitive content (values not shown):\n  ${problems.join("\n  ")}`, 6, problems);
  }
}
