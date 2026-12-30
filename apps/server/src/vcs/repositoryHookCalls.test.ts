// @effect-diagnostics nodeBuiltinImport:off - Reads the source files synchronously.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { assert, it } from "@effect/vitest";

// This test only makes a new call name its kind. The tests of each place check that hooks stay off.
type Kind =
  /** Lecturn's own work or reads: no hook in any mode (`RepositoryHooks` "off", `readHooksOff`). */
  | "own"
  /** For a person, which runs the hooks, or for an agent through `withRepositoryHooksFor`. */
  | "asked"
  /** In a repository that Lecturn itself has just made or cloned. */
  | "fresh"
  /** This form starts no hook; a `status` because it runs without Git's optional locks. */
  | "read"
  /** A word list that is not a Git call. */
  | "other";

const CALLS: Readonly<Record<string, Partial<Record<Kind, string>>>> = {
  "cli/thread.ts": { read: "worktree" },
  "git/GitManager.ts": { asked: "push", read: "status", other: "branch commit push" },
  "git/GitWorkflowService.ts": { read: "symbolic-ref" },
  "mcp/toolkits/project/handlers.ts": { read: "symbolic-ref" },
  "orchestration-v2/ThreadLaunchService.ts": { other: "fetch" },
  "orchestration-v2/ThreadSettlementService.ts": { other: "branch branch" },
  "project/ManagedProjectFolders.ts": { fresh: "add commit" },
  "project/worktreeContainer.ts": { read: "worktree" },
  "pullRequest/PullRequestReviewGuideService.ts": { own: "fetch update-ref worktree diff" },
  "pullRequest/PullRequestWatchDiscovery.ts": { read: "symbolic-ref" },
  "sourceControl/SourceControlRepositoryService.ts": { fresh: "clone" },
  "squire/SquireClock.ts": { own: "update-ref" },
  "stave/SagaWorkbenchEvidence.ts": { read: "symbolic-ref diff status" },
  "stave/StaveOperations.ts": { read: "branch" },
  "storageCleanup.ts": {
    own: "update-ref",
    read: "status submodule submodule submodule symbolic-ref symbolic-ref",
  },
  "triage/TriageService.ts": { fresh: "fetch checkout" },
  "vcs/checkpointCaptureIndex.ts": { own: "update-index" },
  "vcs/GitVcsDriver.ts": {
    own: "add add diff diff diff diff diff diff read-tree read-tree read-tree read-tree reset restore update-index update-index update-index update-index update-index update-ref update-ref update-ref update-ref write-tree write-tree",
    read: "sparse-checkout sparse-checkout status submodule",
  },
  "vcs/GitVcsDriverCore.ts": {
    own: "add diff diff diff diff fetch read-tree read-tree read-tree update-index update-index update-ref",
    // The commit's staging (reset, add, diff) also serves the draft of its message, which is own.
    asked:
      "add add add branch branch branch branch branch branch branch branch branch branch checkout checkout checkout checkout checkout checkout checkout commit diff diff diff diff diff fetch fetch fetch fetch fetch fetch merge pull pull pull pull push push push push push push reset reset reset sparse-checkout submodule submodule update-index update-ref worktree",
    read: "branch branch diff diff status status symbolic-ref symbolic-ref symbolic-ref symbolic-ref symbolic-ref worktree worktree worktree worktree",
  },
  "vcs/worktreeCheckoutCache.ts": {
    own: "read-tree read-tree read-tree read-tree",
    asked: "hook worktree worktree",
    read: "worktree",
  },
  // Storage cleanup removes a worktree as its own work, with hooks off around the whole removal.
  "vcs/worktreeRemoval.ts": { asked: "worktree", read: "status" },
  "workspace/WorkspaceEntries.ts": { read: "worktree" },
  "packages/source-control-azure-devops/src/server/AzureDevOpsSourceControlProvider.ts": {
    read: "symbolic-ref",
  },
  "packages/source-control-forgejo/src/server/ForgejoSourceControlProvider.ts": {
    asked: "checkout checkout fetch reset",
  },
  "packages/source-control-gitcafe/src/server/GitCafeSourceControlProvider.ts": {
    asked: "checkout",
  },
  "packages/source-control-github/src/server/GitHubSourceControlProvider.ts": {
    asked: "fetch merge reset",
  },
  // A scratch clone, but its push publishes what the person asked for.
  "packages/source-control-github/src/server/githubStackRebase.ts": {
    fresh: "checkout fetch push rebase rebase",
  },
  "packages/source-control-gitlab/src/server/GitLabPullRequestCli.ts": {
    other: "merge merge rebase",
  },
  "packages/source-control-tanstack-source/src/server/TanStackSourceSourceControlProvider.ts": {
    asked: "checkout checkout fetch",
  },
};

const HOOK_COMMANDS =
  "add|am|apply|branch|checkout|cherry-pick|clone|commit|diff|fetch|gc|hook|maintenance|merge|mv|notes|pull|push|read-tree|rebase|reflog|reset|restore|revert|rm|sparse-checkout|stash|status|submodule|switch|symbolic-ref|tag|update-index|update-ref|worktree|write-tree";
// An argument list whose first word after Git's own options is one of the commands above. After a
// name it is a property such as `Run["status"]`.
const CALL = new RegExp(
  String.raw`(?<![\w\]])\[\s*(?:(?:"-[cC]"|"--git-dir"),\s*[^,\]]+,\s*|"--[\w-]+",\s*|\.\.\.[\w.]+,\s*|\.\.\.\([^\]]*\]\),\s*)*"(${HOOK_COMMANDS})"(?=[,\s\]])`,
  "g",
);

// Merge methods and other word lists fill files that never run Git.
const RUNS_GIT = /"git"|VcsProcess|GitVcsDriver|\bgit\.execute\(/;

const sorted = (words: ReadonlyArray<string>) => words.toSorted().join(" ");

it("every Git call that can start a repository hook says which kind it is", () => {
  const root = NodePath.resolve(import.meta.dirname, "../../../..");
  const folders = [
    "apps/server/src",
    ...NodeFS.readdirSync(NodePath.join(root, "packages")).map(
      (name) => `packages/${name}/src/server`,
    ),
  ].filter((folder) => NodeFS.existsSync(NodePath.join(root, folder)));
  const found: Record<string, string> = {};
  for (const folder of folders) {
    for (const name of NodeFS.readdirSync(NodePath.join(root, folder), {
      recursive: true,
      encoding: "utf8",
    })) {
      const file = `${folder}/${name.replaceAll("\\", "/")}`.replace("apps/server/src/", "");
      if (!file.endsWith(".ts") || /\.test\.ts$|testkit|fixture|TestShells/i.test(file)) continue;
      const source = NodeFS.readFileSync(NodePath.join(root, folder, name), "utf8");
      if (!RUNS_GIT.test(source)) continue;
      const calls = [...source.replaceAll(/^[ \t]*\/\/.*$/gm, "").matchAll(CALL)].map(
        (match) => match[1]!,
      );
      if (calls.length > 0) found[file] = sorted(calls);
    }
  }
  const declared = Object.fromEntries(
    Object.entries(CALLS).map(([file, kinds]) => [
      file,
      sorted(Object.values(kinds).flatMap((words) => words.split(" "))),
    ]),
  );
  assert.deepEqual(found, declared, "Add the new Git call to CALLS under its kind.");
});
