// Thin GitHub client over `gh api`. All authentication stays inside gh; no token is read here.
import { execFileSync } from "node:child_process";
import { QaError } from "./qa-body.mjs";

export function ghExec(args, input) {
  try {
    return execFileSync("gh", args, { input, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"] });
  } catch (e) {
    const err = new Error(`${e.stderr ?? ""}\n${e.stdout ?? ""}`.trim() || e.message);
    err.notFound = /HTTP 404/.test(e.stderr ?? "");
    throw err;
  }
}

function classify(err, what) {
  const text = err.message;
  if (/INSUFFICIENT_SCOPES|required scopes|read:project/i.test(text)) {
    return new QaError(`${what}: the gh token lacks the project scope. Run: gh auth refresh -h github.com -s project`, 4);
  }
  if (/HTTP 40[13]|FORBIDDEN|Resource not accessible|rate limit/i.test(text)) return new QaError(`${what}: GitHub refused the request. ${text.slice(0, 300)}`, 4);
  const e = new QaError(`${what}: ${text.slice(0, 500)}`, 1);
  e.notFound = err.notFound;
  return e;
}

export function createClient({ owner = "RonenMars", exec = ghExec } = {}) {
  const rest = (method, path, body) => {
    const args = ["api", "-X", method, "-H", "X-GitHub-Api-Version: 2022-11-28", path];
    if (body !== undefined) args.push("--input", "-");
    let out;
    try {
      out = exec(args, body === undefined ? undefined : JSON.stringify(body));
    } catch (e) {
      throw classify(e, `${method} ${path}`);
    }
    return out.trim() ? JSON.parse(out) : null;
  };
  const maybe = (path) => {
    try {
      return rest("GET", path);
    } catch (e) {
      if (e.notFound) return null;
      throw e;
    }
  };
  const pages = (path) => {
    const all = [];
    for (let page = 1; ; page += 1) {
      const batch = rest("GET", `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      all.push(...batch);
      if (batch.length < 100) return all;
    }
  };
  const gql = (query, variables = {}) => {
    let out;
    try {
      out = exec(["api", "graphql", "--input", "-"], JSON.stringify({ query, variables }));
    } catch (e) {
      throw classify(e, "GraphQL");
    }
    const json = JSON.parse(out);
    if (json.errors?.length) throw classify(new Error(JSON.stringify(json.errors)), "GraphQL");
    return json.data;
  };

  const repoPath = (repo) => `repos/${owner}/${repo}`;
  const toIssue = (repo, i) => ({
    repo,
    number: i.number,
    id: i.id,
    nodeId: i.node_id,
    title: i.title,
    body: i.body ?? "",
    state: i.state,
    author: i.user?.login,
    url: i.html_url,
    labels: (i.labels ?? []).map((l) => l.name ?? l),
  });

  const FIELD_PARTS = `__typename ... on ProjectV2FieldCommon { id databaseId name dataType }
    ... on ProjectV2SingleSelectField { options { id name color description } }
    ... on ProjectV2MultiSelectField { multiSelectOptions { id name color description } }`;
  // Both select types are read under `options`; the input key differs by type.
  const optionsKey = (dataType) => (dataType === "MULTI_SELECT" ? "multiSelectOptions" : "singleSelectOptions");

  return {
    owner,
    login: () => rest("GET", "user").login,

    // ----- repositories -----
    getRepo(repo) {
      const r = maybe(repoPath(repo));
      // open_issues_count includes open pull requests, which the issues list also returns.
      return r && { name: r.name, archived: r.archived, openIssues: r.open_issues_count };
    },
    listRepos: () => pages(`users/${owner}/repos?type=owner`).map((r) => ({ name: r.name, archived: r.archived })),

    // ----- issues -----
    getIssue: (repo, n) => toIssue(repo, rest("GET", `${repoPath(repo)}/issues/${n}`)),
    // The list can trail a create by a few seconds; publish guards retries with a log line.
    listQaIssues: (repo) =>
      pages(`${repoPath(repo)}/issues?labels=tb-qa&state=all&creator=${owner}`)
        .filter((i) => !i.pull_request)
        .map((i) => toIssue(repo, i)),
    listOpenIssues: (repo) => pages(`${repoPath(repo)}/issues?state=open`).map((i) => ({ ...toIssue(repo, i), pr: Boolean(i.pull_request) })),
    createIssue: (repo, { title, body, labels }) => toIssue(repo, rest("POST", `${repoPath(repo)}/issues`, { title, body, labels })),
    updateIssue: (repo, n, patch) => toIssue(repo, rest("PATCH", `${repoPath(repo)}/issues/${n}`, patch)),
    addLabels: (repo, n, labels) => rest("POST", `${repoPath(repo)}/issues/${n}/labels`, { labels }),
    hasLabel: (repo, name) => Boolean(maybe(`${repoPath(repo)}/labels/${encodeURIComponent(name)}`)),
    ensureLabel(repo, name, color, description) {
      if (this.hasLabel(repo, name)) return false;
      rest("POST", `${repoPath(repo)}/labels`, { name, color, description });
      return true;
    },
    listComments: (repo, n) =>
      pages(`${repoPath(repo)}/issues/${n}/comments`).map((c) => ({
        author: c.user?.login,
        association: c.author_association,
        body: c.body ?? "",
        createdAt: c.created_at,
        url: c.html_url,
      })),

    // ----- native dependencies -----
    listBlockedBy: (repo, n) =>
      pages(`${repoPath(repo)}/issues/${n}/dependencies/blocked_by`).map((i) => ({
        repo: i.repository_url.split("/").pop(),
        owner: i.repository_url.split("/").at(-2),
        number: i.number,
        id: i.id,
        state: i.state,
      })),
    addBlockedBy: (repo, n, blockerId) => rest("POST", `${repoPath(repo)}/issues/${n}/dependencies/blocked_by`, { issue_id: blockerId }),

    // ----- evidence -----
    getPull(repo, n) {
      const p = rest("GET", `${repoPath(repo)}/pulls/${n}`);
      return { number: p.number, state: p.state, merged: Boolean(p.merged_at), mergeCommitSha: p.merged_at ? p.merge_commit_sha : null, headSha: p.head.sha };
    },
    /** True when commit `base` is part of the history of `head` (a sha or tag). */
    contains(repo, base, head) {
      const c = maybe(`${repoPath(repo)}/compare/${base}...${encodeURIComponent(head)}?per_page=1`);
      return Boolean(c) && ["ahead", "identical"].includes(c.status);
    },
    getRelease: (repo, tag) => maybe(`${repoPath(repo)}/releases/tags/${encodeURIComponent(tag)}`),

    // ----- projects -----
    findProjects(title) {
      const found = [];
      let after = null;
      do {
        const page = gql(
          `query($login:String!,$after:String){ user(login:$login){ projectsV2(first:100,after:$after){ nodes{ id number title url closed public } pageInfo{ hasNextPage endCursor } } } }`,
          { login: owner, after },
        ).user.projectsV2;
        found.push(...page.nodes.filter((p) => p.title === title && !p.closed));
        after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
      } while (after);
      return found;
    },
    createProject(title) {
      const ownerId = gql(`query($login:String!){ user(login:$login){ id } }`, { login: owner }).user.id;
      return gql(`mutation($ownerId:ID!,$title:String!){ createProjectV2(input:{ownerId:$ownerId,title:$title}){ projectV2{ id number title url public closed } } }`, { ownerId, title })
        .createProjectV2.projectV2;
    },
    getProject(id) {
      const p = gql(
        `query($id:ID!){ node(id:$id){ ... on ProjectV2 { id number title url public shortDescription readme
          fields(first:100){ nodes{ ${FIELD_PARTS} } }
          repositories(first:50){ nodes{ nameWithOwner } }
          views(first:50){ nodes{ id name layout filter verticalGroupByFields(first:5){ nodes{ ... on ProjectV2FieldCommon { name } } } } } } } }`,
        { id },
      ).node;
      return {
        ...p,
        fields: p.fields.nodes.map(({ multiSelectOptions, ...f }) => (multiSelectOptions ? { ...f, options: multiSelectOptions } : f)),
        repositories: p.repositories.nodes.map((r) => r.nameWithOwner),
        views: p.views.nodes.map((v) => ({ id: v.id, name: v.name, layout: v.layout, filter: v.filter ?? "", columnBy: v.verticalGroupByFields.nodes.map((f) => f.name) })),
      };
    },
    updateProject(id, input) {
      gql(`mutation($input:UpdateProjectV2Input!){ updateProjectV2(input:$input){ projectV2{ id } } }`, { input: { projectId: id, ...input } });
    },
    linkRepo(projectId, repo) {
      const repositoryId = rest("GET", repoPath(repo)).node_id;
      gql(`mutation($projectId:ID!,$repositoryId:ID!){ linkProjectV2ToRepository(input:{projectId:$projectId,repositoryId:$repositoryId}){ repository{ id } } }`, { projectId, repositoryId });
    },
    createField(projectId, { name, dataType, options }) {
      gql(`mutation($input:CreateProjectV2FieldInput!){ createProjectV2Field(input:$input){ projectV2Field{ ... on ProjectV2FieldCommon { id } } } }`, {
        input: { projectId, name, dataType, ...(options ? { [optionsKey(dataType)]: options } : {}) },
      });
    },
    /** `options` must include the existing ones with their ids, or items lose their values. */
    updateFieldOptions(fieldId, options, dataType) {
      gql(`mutation($input:UpdateProjectV2FieldInput!){ updateProjectV2Field(input:$input){ projectV2Field{ ... on ProjectV2FieldCommon { id } } } }`, {
        input: { fieldId, [optionsKey(dataType)]: options },
      });
    },
    updateView(viewId, input) {
      gql(`mutation($input:UpdateProjectV2ViewInput!){ updateProjectV2View(input:$input){ clientMutationId } }`, { input: { viewId, ...input } });
    },
    // Only REST can set a board's column field at creation time.
    // The docs say {user_id} here, but only the login works; the numeric id answers 404.
    createView(projectNumber, view) {
      rest("POST", `users/${owner}/projectsV2/${projectNumber}/views`, view);
    },
    addItem: (projectId, contentId) =>
      gql(`mutation($projectId:ID!,$contentId:ID!){ addProjectV2ItemById(input:{projectId:$projectId,contentId:$contentId}){ item{ id } } }`, { projectId, contentId })
        .addProjectV2ItemById.item.id,
    archiveItem: (projectId, itemId) =>
      gql(`mutation($projectId:ID!,$itemId:ID!){ archiveProjectV2Item(input:{projectId:$projectId,itemId:$itemId}){ item{ id } } }`, { projectId, itemId }),
    getItem(projectId, issueNodeId) {
      const nodes = gql(
        `query($id:ID!){ node(id:$id){ ... on Issue { projectItems(first:50,includeArchived:true){ nodes{ id project{ id }
          stage: fieldValueByName(name:"QA Stage"){ ... on ProjectV2ItemFieldSingleSelectValue { name } } } } } } }`,
        { id: issueNodeId },
      ).node.projectItems.nodes;
      const item = nodes.find((n) => n.project.id === projectId);
      return item ? { itemId: item.id, stage: item.stage?.name ?? null } : null;
    },
    setField(projectId, itemId, fieldId, value) {
      if (value.text === "") {
        gql(`mutation($input:ClearProjectV2ItemFieldValueInput!){ clearProjectV2ItemFieldValue(input:$input){ projectV2Item{ id } } }`, { input: { projectId, itemId, fieldId } });
        return;
      }
      gql(`mutation($input:UpdateProjectV2ItemFieldValueInput!){ updateProjectV2ItemFieldValue(input:$input){ projectV2Item{ id } } }`, { input: { projectId, itemId, fieldId, value } });
    },
    listItems(projectId) {
      const text = (name) => `fieldValueByName(name:"${name}"){ ... on ProjectV2ItemFieldTextValue { text } ... on ProjectV2ItemFieldSingleSelectValue { name } ... on ProjectV2ItemFieldMultiSelectValue { options { name } } }`;
      const items = [];
      const skipped = {};
      let after = null;
      do {
        // ponytail: an issue's first 100 labels only; no issue here comes near that.
        const page = gql(
          `query($id:ID!,$after:String){ node(id:$id){ ... on ProjectV2 { items(first:100,after:$after){ pageInfo{ hasNextPage endCursor }
            nodes{ id type content{ ... on Issue { number title url state body author{ login } labels(first:100){ nodes{ name } } repository{ name } } }
              stage: ${text("QA Stage")} run: ${text("Integration Run")} build: ${text("Build")} scope: ${text("QA Scope")}
              priority: ${text("Priority")} repos: ${text("Repos")} workType: ${text("Work Type")} tags: ${text("Tags")} } } } } }`,
          { id: projectId, after },
        ).node.items;
        for (const n of page.nodes) {
          // Pull requests, drafts and cards hidden from this token are not issues: counted, never read.
          if (n.type !== "ISSUE") {
            skipped[n.type] = (skipped[n.type] ?? 0) + 1;
            continue;
          }
          const c = n.content;
          const v = (f) => f?.name ?? f?.text ?? "";
          const names = (f) => f?.options?.map((o) => o.name) ?? [];
          items.push({
            id: n.id, type: n.type, repo: c.repository.name, number: c.number, title: c.title, url: c.url, body: c.body ?? "", author: c.author?.login,
            labels: c.labels.nodes.map((l) => l.name), stage: v(n.stage), run: v(n.run), build: v(n.build), scope: v(n.scope),
            priority: v(n.priority), repos: names(n.repos), workType: names(n.workType), tags: names(n.tags),
          });
        }
        after = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
      } while (after);
      return { items, skipped };
    },
  };
}
