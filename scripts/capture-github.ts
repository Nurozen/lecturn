// @effect-diagnostics nodeBuiltinImport:off globalDate:off - Capture-only (batch-d4000a, not for merge).
// A made-up GitHub on a Unix socket: `gh config get http_unix_socket` sends every API call of the fixture servers here.
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";

type Obj = Record<string, unknown>;
type Selection =
  | { readonly kind: "field"; readonly alias: string; readonly name: string; readonly args: Obj; readonly on: ReadonlyArray<Directive>; readonly sub: ReadonlyArray<Selection> | null }
  | { readonly kind: "inline"; readonly type: string | null; readonly on: ReadonlyArray<Directive>; readonly sub: ReadonlyArray<Selection> }
  | { readonly kind: "spread"; readonly name: string; readonly on: ReadonlyArray<Directive> };
type Directive = { readonly name: string; readonly args: Obj };
const VARIABLE = Symbol("variable");
const ABSTRACT = new Set(["Actor", "Assignable", "Assignee", "Closable", "Comment", "IssueOrPullRequest", "IssueTimelineItems", "Labelable", "Node", "Reactable", "RepositoryOwner", "RequestedReviewer", "StatusCheckRollupContext", "Updatable"]);

/** Enough of GraphQL for the server's generated documents: queries, fragments, aliases, `@include` and `@skip`. */
function parseDocument(source: string) {
  const tokens = source.replace(/#[^\n]*/g, "").match(/\.\.\.|"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?|[A-Za-z_]\w*|[{}()[\]:!=$@|&]/g) ?? [];
  let at = 0;
  const peek = () => tokens[at];
  const next = () => tokens[at++]!;
  const value = (): unknown => {
    const token = next();
    if (token === "$") return { [VARIABLE]: next() };
    if (token === "[") { const list: unknown[] = []; while (peek() !== "]") list.push(value()); next(); return list; }
    if (token === "{") { const out: Obj = {}; while (peek() !== "}") { const key = next(); next(); out[key] = value(); } next(); return out; }
    if (token.startsWith('"')) return JSON.parse(token);
    if (/^-?\d/.test(token)) return Number(token);
    return token === "true" ? true : token === "false" ? false : token === "null" ? null : token;
  };
  const args = (): Obj => {
    const out: Obj = {};
    if (peek() !== "(") return out;
    next();
    while (peek() !== ")") { const key = next(); next(); out[key] = value(); }
    next();
    return out;
  };
  const directives = () => { const out: Directive[] = []; while (peek() === "@") { next(); const name = next(); out.push({ name, args: args() }); } return out; };
  const selections = (): Selection[] => {
    const out: Selection[] = [];
    next();
    while (peek() !== "}") {
      if (peek() === "...") {
        next();
        if (peek() === "on") { next(); const type = next(); const on = directives(); out.push({ kind: "inline", type, on, sub: selections() }); }
        else if (peek() === "{" || peek() === "@") { const on = directives(); out.push({ kind: "inline", type: null, on, sub: selections() }); }
        else { const name = next(); out.push({ kind: "spread", name, on: directives() }); }
        continue;
      }
      const first = next();
      let name = first;
      if (peek() === ":") { next(); name = next(); }
      const input = args();
      const on = directives();
      out.push({ kind: "field", alias: first, name, args: input, on, sub: peek() === "{" ? selections() : null });
    }
    next();
    return out;
  };
  const fragments = new Map<string, { type: string; sub: Selection[] }>();
  const operations = new Map<string, { kind: string; sub: Selection[] }>();
  while (at < tokens.length) {
    if (peek() === "fragment") { next(); const name = next(); next(); const type = next(); directives(); fragments.set(name, { type, sub: selections() }); continue; }
    if (peek() === "{") { operations.set("", { kind: "query", sub: selections() }); continue; }
    const kind = next();
    const name = peek() === "(" || peek() === "{" ? "" : next();
    if (peek() === "(") { let depth = 0; do { const token = next(); depth += token === "(" ? 1 : token === ")" ? -1 : 0; } while (depth > 0); }
    directives();
    operations.set(name, { kind, sub: selections() });
  }
  return { fragments, operations };
}

function execute(source: string, operationName: string | undefined, variables: Obj, root: Obj) {
  const { fragments, operations } = parseDocument(source);
  const operation = operations.get(operationName ?? "") ?? [...operations.values()][0];
  if (!operation || operation.kind !== "query") throw new Error("This GitHub is read-only.");
  const bind = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(bind);
    if (value === null || typeof value !== "object") return value;
    if (VARIABLE in value) return variables[(value as { [VARIABLE]: string })[VARIABLE]] ?? null;
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, bind(entry)]));
  };
  const wanted = (on: ReadonlyArray<Directive>) => on.every((entry) => (entry.name === "include" ? bind(entry.args.if) === true : entry.name === "skip" ? bind(entry.args.if) !== true : true));
  const fits = (type: string | null, value: Obj) => type === null || value.__typename === undefined || value.__typename === type || ABSTRACT.has(type);
  const names = (sub: ReadonlyArray<Selection>): string[] => sub.flatMap((entry) => (entry.kind === "field" ? [entry.name] : entry.kind === "inline" ? names(entry.sub) : names(fragments.get(entry.name)?.sub ?? [])));
  const resolve = (value: unknown, sub: ReadonlyArray<Selection> | null): unknown => {
    if (value === undefined && sub !== null && names(sub).some((name) => ["nodes", "pageInfo", "totalCount"].includes(name))) {
      return resolve({ nodes: [], totalCount: 0 }, sub);
    }
    if (value === null || value === undefined) return null;
    if (Array.isArray(value)) return value.map((entry) => resolve(entry, sub));
    if (sub === null || typeof value !== "object") return value;
    const object = value as Obj;
    const out: Obj = {};
    const take = (list: ReadonlyArray<Selection>) => {
      for (const entry of list) {
        if (!wanted(entry.on)) continue;
        if (entry.kind === "inline") { if (fits(entry.type, object)) take(entry.sub); continue; }
        if (entry.kind === "spread") { const fragment = fragments.get(entry.name); if (fragment && fits(fragment.type, object)) take(fragment.sub); continue; }
        if (entry.name === "pageInfo") { out[entry.alias] = { hasNextPage: false, hasPreviousPage: false, endCursor: null, startCursor: null }; continue; }
        const found = object[entry.name];
        const input = bind(entry.args) as Obj;
        const result = resolve(typeof found === "function" ? (found as (input: Obj) => unknown)(input) : found, entry.sub);
        const before = out[entry.alias];
        out[entry.alias] = before && result && typeof before === "object" && typeof result === "object" && !Array.isArray(before) ? { ...before, ...result } : result;
      }
    };
    take(sub);
    return out;
  };
  return resolve(root, operation.sub);
}

const SHA = "a".repeat(40);
const BASE_SHA = "b".repeat(40);
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const person = (login: string, name: string) => ({ __typename: "User", id: `user-${login}`, databaseId: login.length, login, name, avatarUrl: "https://example.test/avatar.png" });
const ALEX = person("alex-rivera", "Alex Rivera");
const SAM = person("sam-okafor", "Sam Okafor");
const MINA = person("mina-lind", "Mina Lind");
const label = (name: string, color: string) => ({ name, color, description: null });
// Capture-only (batch-d4000a): the issue statuses of the github.com preview.
const STATUSES = [["Todo", "OPEN", null], ["In progress", "OPEN", null], ["Done", "CLOSED", "COMPLETED"]].map(([name, state, stateReason], index) => ({
  __typename: "PlanningStatus", id: `status-${index}`, name, category: { __typename: "PlanningStatusCategory", key: `category-${index}`, state, stateReason },
}));
const LABELS = [label("bug", "d73a4a"), label("handoff", "1d76db"), label("mobile", "0e8a16"), label("needs design", "fbca04"), label("good first issue", "7057ff")];
const connection = (nodes: ReadonlyArray<unknown>) => ({ totalCount: nodes.length, nodes });

const ISSUES = [
  { number: 118, title: "Handoff keeps the old terminal size after the phone rotates", labels: [0, 1, 2], author: SAM, assignees: [ALEX], comments: 3, hours: 2, state: "OPEN" },
  { number: 117, title: "Show which machine still runs a command before a handoff", labels: [1, 3], author: MINA, assignees: [], comments: 1, hours: 9, state: "OPEN" },
  { number: 112, title: "Settled threads lose their place when the list reloads", labels: [0], author: ALEX, assignees: [SAM, MINA], comments: 7, hours: 30, state: "OPEN" },
  { number: 109, title: "Let a saved view remember the search text", labels: [2, 4], author: MINA, assignees: [ALEX], comments: 0, hours: 52, state: "OPEN" },
  { number: 104, title: "A very long title that has to wrap on a phone: the review sheet should name the branch, the base and the machine that pushed last", labels: [2, 3], author: SAM, assignees: [], comments: 12, hours: 98, state: "OPEN" },
  { number: 98, title: "Quiet hours for agent notifications", labels: [], author: ALEX, assignees: [], comments: 4, hours: 200, state: "OPEN" },
  { number: 91, title: "Terminal font ignores the system text size", labels: [0, 2], author: SAM, assignees: [ALEX], comments: 2, hours: 300, state: "CLOSED" },
].map((issue) => ({
  __typename: "Issue", id: `issue-${issue.number}`, number: issue.number, title: issue.title, state: issue.state, stateReason: issue.state === "CLOSED" ? "COMPLETED" : null,
  url: `https://github.com/nurozen/lecturn/issues/${issue.number}`, createdAt: ago(issue.hours + 40), updatedAt: ago(issue.hours), closedAt: issue.state === "CLOSED" ? ago(issue.hours) : null,
  author: issue.author, assignees: connection(issue.assignees), labels: connection(issue.labels.map((index) => LABELS[index])),
  body: "The phone turns to landscape while a command runs.\n\n1. Open a thread with a running command\n2. Hand it off to another machine\n3. Rotate the phone\n\n- [x] Happens on every machine\n- [ ] Happens with an external keyboard\n\n```bash\npnpm handoff check --rotate\n```\n\nThe terminal keeps **80 columns** until it is opened again.",
  viewerCanUpdate: true, viewerCanClose: true, viewerCanReopen: true, viewerCanSetStatus: true, reactionGroups: [],
  status: STATUSES[issue.state === "CLOSED" ? 2 : issue.number === 118 ? 1 : 0],
  comments: {
    totalCount: issue.comments,
    nodes: issue.comments === 0 ? [] : [
      { id: `comment-${issue.number}-1`, author: MINA, body: "I see the same on the tablet. The size is right after the thread is opened again.", createdAt: ago(issue.hours + 6), url: `https://github.com/nurozen/lecturn/issues/${issue.number}#issuecomment-1`, reactionGroups: [] },
      { id: `comment-${issue.number}-2`, author: ALEX, body: "Fixed by sending the size again when the handoff lands. See `handoff.ts`.", createdAt: ago(issue.hours), url: `https://github.com/nurozen/lecturn/issues/${issue.number}#issuecomment-2`, reactionGroups: [] },
    ],
  },
  closedByPullRequestsReferences: connection([{ number: 42, title: "Keep the remote handoff in sync", url: "https://github.com/nurozen/lecturn/pull/42", state: "OPEN", isDraft: false, repository: { nameWithOwner: "nurozen/lecturn" } }]),
  timelineItems: connection([
    { __typename: "LabeledEvent", id: `event-${issue.number}-1`, createdAt: ago(issue.hours + 30), actor: SAM, label: { name: "handoff" } },
    { __typename: "AssignedEvent", id: `event-${issue.number}-2`, createdAt: ago(issue.hours + 20), actor: MINA, assignee: ALEX },
  ]),
}));

const hunk = (lines: ReadonlyArray<string>) => `@@ -1,${lines.filter((line) => !line.startsWith("+")).length} +1,${lines.filter((line) => !line.startsWith("-")).length} @@\n${lines.join("\n")}`;
const SMALL_PATCH = hunk([" export interface Handoff {", "   readonly threadId: string;", "-  readonly terminal: string;", "+  readonly terminal: string | null;", "+  readonly size: { columns: number; rows: number };", " }", " ", " export function handoff(thread: Thread): Handoff {", "-  return { threadId: thread.id, terminal: thread.terminal };", "+  const terminal = thread.terminals.at(-1) ?? null;", "+  return { threadId: thread.id, terminal, size: thread.size };", " }"]);
const TABLE_LINES = Array.from({ length: 900 }, (_, index) => `+  "machine-${String(index + 1).padStart(3, "0")}": { ready: ${index % 3 !== 0}, latencyMs: ${90 + ((index * 37) % 160)} },`);
const DOC_PATCH = hunk([" # Handoff", " ", "-The terminal stays on the first machine.", "+The terminal, its size and the diff move with the thread.", " "]);
// GitHub leaves `patch` out of a file it finds too large; the app then shows a row that loads it.
const FILES = [
  { filename: "apps/mobile/src/features/home/handoff.ts", status: "modified", additions: 4, deletions: 2, changes: 6, patch: SMALL_PATCH },
  { filename: "apps/mobile/src/features/home/handoffTable.json", status: "added", additions: TABLE_LINES.length, deletions: 0, changes: TABLE_LINES.length },
  { filename: "docs/handoff.md", status: "modified", additions: 1, deletions: 1, changes: 2, patch: DOC_PATCH },
].map((file) => ({ ...file, sha: SHA, blob_url: "https://example.test/blob", raw_url: "https://example.test/raw", contents_url: "https://example.test/contents" }));
const section = (path: string, body: string, added = false) =>
  `diff --git a/${path} b/${path}\n${added ? "new file mode 100644\n" : ""}index ${"b".repeat(9)}..${"a".repeat(9)}${added ? "" : " 100644"}\n--- ${added ? "/dev/null" : `a/${path}`}\n+++ b/${path}\n${body}\n`;
const FULL_DIFF = [
  section(FILES[0]!.filename, SMALL_PATCH),
  section(FILES[1]!.filename, `@@ -0,0 +1,${TABLE_LINES.length} @@\n${TABLE_LINES.join("\n")}`, true),
  section(FILES[2]!.filename, DOC_PATCH),
].join("");

const CHECKS = [["Typecheck", "SUCCESS"], ["Mobile native", "SUCCESS"], ["Server tests", "SUCCESS"], ["Release smoke", null]].map(([name, conclusion]) => ({
  __typename: "CheckRun", name, status: conclusion === null ? "IN_PROGRESS" : "COMPLETED", conclusion, startedAt: ago(2), completedAt: conclusion === null ? null : ago(1),
  detailsUrl: "https://example.test/check", isRequired: conclusion !== null, checkSuite: { workflowRun: { event: "pull_request", runNumber: 7, workflow: { id: "workflow-ci", name: "CI" } } },
}));
const pullRequest = (repository: string, input: { number: number; title: string; head: string; hours: number; author: Obj; labels: number[]; draft?: boolean; checks: string; review: string | null; additions: number; deletions: number; asksViewer?: boolean }) => ({
  __typename: "PullRequest", id: `pull-${input.number}`, number: input.number, title: input.title, url: `https://github.com/${repository}/pull/${input.number}`,
  body: "Hand a thread to another machine **without** losing the terminal.\n\n- keeps the terminal and its size\n- keeps the diff that was open\n\nFixes #118.",
  state: "OPEN", isDraft: input.draft === true, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: input.review, additions: input.additions, deletions: input.deletions,
  changedFiles: FILES.length, createdAt: ago(input.hours + 30), updatedAt: ago(input.hours), mergedAt: null, closedAt: null, headRefName: input.head, baseRefName: "main", headRefOid: SHA,
  isCrossRepository: false, maintainerCanModify: true, headRepositoryOwner: { __typename: "User", id: "owner", login: repository.split("/")[0] }, headRepository: { id: "repository", nameWithOwner: repository, viewerPermission: "WRITE" },
  headRef: { id: `ref-${input.number}` }, author: input.author, autoMergeRequest: null, viewerCanUpdate: true, viewerDidAuthor: false, viewerCanUpdateBranch: false, baseRef: { compare: { behindBy: 0 } },
  repository: { nameWithOwner: repository }, reviewRequests: connection(input.asksViewer ? [{ requestedReviewer: ALEX }] : []), latestReviews: connection([]),
  labels: connection(input.labels.map((index) => LABELS[index])), isMergeQueueEnabled: false, viewerMergeBodyText: "",
  commits: connection([{ commit: { __typename: "Commit", id: "commit-1", oid: SHA, messageHeadline: "Send the terminal size with the handoff", committedDate: ago(input.hours + 1), parents: { totalCount: 1 }, authors: connection([{ name: input.author.name, email: "sam@example.test", avatarUrl: "https://example.test/avatar.png", user: { login: input.author.login } }]), statusCheckRollup: { state: input.checks, contexts: connection(CHECKS) } } }]),
  comments: connection([{ __typename: "IssueComment", id: "pr-comment-1", body: "The rotation case works on my phone now.", createdAt: ago(input.hours + 1), lastEditedAt: null, url: `https://github.com/${repository}/pull/${input.number}#issuecomment-1`, isMinimized: false, author: MINA, reactionGroups: [] }]),
  reviews: connection([]), reviewThreads: connection([]), reactionGroups: [], timelineItems: connection([]),
  files: connection(FILES.map((file) => ({ path: file.filename, additions: file.additions, deletions: file.deletions, viewerViewedState: "UNVIEWED" }))),
});
const pulls = (repository: string) => [
  pullRequest(repository, { number: 42, title: "Keep the remote handoff in sync", head: "feature/remote-handoff", hours: 1, author: SAM, labels: [1, 2], checks: "PENDING", review: "REVIEW_REQUIRED", additions: 905, deletions: 3, asksViewer: true }),
  pullRequest(repository, { number: 41, title: "Draw the usage pattern behind the bars", head: "feat/usage-pattern", hours: 5, author: MINA, labels: [3], checks: "SUCCESS", review: "APPROVED", additions: 88, deletions: 21 }),
  pullRequest(repository, { number: 39, title: "Name the machine in every handoff message", head: "feat/machine-names", hours: 26, author: ALEX, labels: [], checks: "FAILURE", review: "CHANGES_REQUESTED", additions: 214, deletions: 160 }),
  pullRequest(repository, { number: 36, title: "Try a quieter arrival sound", head: "try/arrival-sound", hours: 70, author: SAM, labels: [4], draft: true, checks: "SUCCESS", review: null, additions: 12, deletions: 4 }),
];
const known = (name: string) => /^(?:nurozen|moonbase)\/lecturn$/i.test(name);
const repositoryOf = (name: string): Obj | null => {
  const listed = known(name);
  const list = listed ? pulls(name) : [];
  const issues = listed ? ISSUES : [];
  return {
    id: "repository", nameWithOwner: name, viewerPermission: "WRITE", mergeCommitAllowed: true, squashMergeAllowed: true, rebaseMergeAllowed: false, autoMergeAllowed: true, defaultBranchRef: { name: "main" },
    issue: (input: Obj) => issues.find((entry) => entry.number === input.number) ?? null,
    pullRequest: (input: Obj) => list.find((entry) => entry.number === input.number) ?? null,
    issueOrPullRequest: (input: Obj) => [...issues, ...list].find((entry) => entry.number === input.number) ?? null,
    pullRequests: (input: Obj) => connection(input.headRefName === undefined || input.headRefName === null ? list : list.filter((entry) => entry.headRefName === input.headRefName)),
    labels: connection(LABELS), assignableUsers: connection([ALEX, SAM, MINA]), mentionableUsers: connection([ALEX, SAM, MINA]), issueTemplates: [], templateDirectory: null, planningStatuses: connection(STATUSES),
  };
};
const search = (input: Obj) => {
  const q = String(input.query ?? "");
  const names = [...q.matchAll(/repo:"?([\w.-]+\/[\w.-]+)/g)].map((match) => match[1]!);
  const closed = /(?:is|state):closed/.test(q);
  const open = /(?:is|state):open/.test(q);
  if (/(?:is|type):(?:pr|pull-request)/.test(q)) return connection(closed ? [] : names.filter(known).flatMap(pulls));
  if (!names.some(known)) return connection([]);
  return connection(ISSUES.filter((issue) => (closed ? issue.state === "CLOSED" : open ? issue.state === "OPEN" : true)));
};
const ROOT: Obj = {
  viewer: ALEX, search,
  repository: (input: Obj) => repositoryOf(`${String(input.owner)}/${String(input.name)}`),
  nodes: (input: Obj) => ((input.ids as string[] | null) ?? []).map((id) => [ALEX, SAM, MINA].find((user) => user.id === id) ?? (id.startsWith("commit") ? { __typename: "Commit", oid: SHA, additions: 905, deletions: 3 } : null)),
};

function rest(method: string, path: string, accept: string): { status: number; body: string; type?: string } {
  const json = (body: unknown, status = 200) => ({ status, body: JSON.stringify(body) });
  if (method !== "GET") return json({ message: "This GitHub is read-only." }, 403);
  if (path === "/user") return json({ login: ALEX.login, id: 7, name: ALEX.name });
  if (path === "/rate_limit") return json({ resources: {} });
  const pull = /^\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)(\/files)?$/.exec(path);
  if (pull && known(pull[1]!)) {
    if (pull[3]) return json(FILES);
    if (accept.includes("diff")) return { status: 200, body: FULL_DIFF, type: "text/plain" };
    return json({ number: Number(pull[2]), base: { sha: BASE_SHA, ref: "main" }, head: { sha: SHA, ref: "feature/remote-handoff" } });
  }
  const commit = /^\/repos\/([^/]+\/[^/]+)\/commits\/[0-9a-f]{40}$/.exec(path);
  if (commit && known(commit[1]!)) return accept.includes("diff") ? { status: 200, body: FULL_DIFF, type: "text/plain" } : json({ sha: SHA, parents: [{ sha: BASE_SHA }], files: FILES });
  if (/\/compare\//.test(path)) return json({ merge_base_commit: { sha: BASE_SHA }, behind_by: 0 });
  if (/\/actions\/runs$/.test(path)) return json({ total_count: 0, workflow_runs: [] });
  if (/\/(?:stacks|comments|reviews|issues|labels|check-runs|statuses)$/.test(path)) return json([]);
  // F9: a file that cannot be read for a passing reason, so the app asks again later (404 ends its tries).
  if (process.env.CAPTURE_FILE_ERROR === "1" && /\/contents\//.test(path)) return json({ message: "Server Error" }, 500);
  return json({ message: "Not Found" }, 404);
}

/** Starts the made-up GitHub and returns the socket path; `requests` collects one line per call for the log. */
export async function startCaptureGitHub(socketPath: string, note: (line: string) => void): Promise<NodeHttp.Server> {
  await NodeFSP.rm(socketPath, { force: true });
  const server = NodeHttp.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const url = new URL(request.url ?? "/", "http://github.test");
      let answer: { status: number; body: string; type?: string };
      let what = `${request.method} ${url.pathname}`;
      try {
        if (url.pathname.endsWith("/graphql")) {
          const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { query: string; variables?: Obj; operationName?: string };
          const name = body.operationName ?? /(?:query|mutation)\s+(\w+)/.exec(body.query)?.[1];
          what = `graphql ${name}`;
          answer = { status: 200, body: JSON.stringify({ data: execute(body.query, name, body.variables ?? {}, ROOT) }) };
        } else answer = rest(request.method ?? "GET", url.pathname.replace(/^\/api\/v3/, ""), String(request.headers.accept ?? ""));
      } catch (error) {
        answer = { status: 200, body: JSON.stringify({ data: null, errors: [{ message: String(error) }] }) };
      }
      note(`CAPTURE-GITHUB ${what} ${answer.status} ${answer.body.length}${/"errors":/.test(answer.body.slice(0, 60)) ? ` ${answer.body.slice(0, 200)}` : ""}`);
      response.writeHead(answer.status, { "content-type": answer.type ?? "application/json", "x-ratelimit-limit": "5000", "x-ratelimit-remaining": "4990", "x-ratelimit-used": "10", "x-ratelimit-reset": String(Math.floor(Date.now() / 1_000) + 3_600) });
      response.end(answer.body);
    });
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(socketPath, resolve); });
  return server;
}

/** The `gh` of the fixture servers: signed in as a made-up person, with no way to reach the real GitHub. */
export async function writeCaptureGh(binDirectory: string, socketPath: string): Promise<void> {
  const status = JSON.stringify({ hosts: { "github.com": [{ state: "success", active: true, host: "github.com", login: ALEX.login, tokenSource: "keyring", scopes: "repo", gitProtocol: "https" }] } });
  await NodeFSP.writeFile(
    NodePath.join(binDirectory, "gh"),
    `#!/bin/sh\ncase "$1 $2" in\n  "--version "*) echo "gh version 2.83.0 (2026-01-15)";;\n  "config get") [ "$3" = http_unix_socket ] && echo '${socketPath}';;\n  "auth token") echo "gho_capturefixture";;\n  "auth status") echo '${status}';;\n  *) echo "the capture gh does not know: $*" >&2; exit 1;;\nesac\n`,
    { mode: 0o755 },
  );
}
