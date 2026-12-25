import * as AzureDevOps from "@lecturn/source-control-azure-devops/shared/definition";
import * as Bitbucket from "@lecturn/source-control-bitbucket/shared/definition";
import { makeSourceControlDefinitionRegistry } from "@lecturn/source-control-core/shared/definition";
import * as CursorOrigin from "@lecturn/source-control-cursor-origin/shared/definition";
import * as Forgejo from "@lecturn/source-control-forgejo/shared/definition";
import * as GitCafe from "@lecturn/source-control-gitcafe/shared/definition";
import * as GitHub from "@lecturn/source-control-github/shared/definition";
import * as GitLab from "@lecturn/source-control-gitlab/shared/definition";

export { canonicalizePullRequestUrl as canonicalizeGitCafePullRequestUrl } from "@lecturn/source-control-gitcafe/shared/definition";

/**
 * GitHub comes first to preserve the client default for repositories with an unknown host.
 * GitCafe and Cursor Origin claim URLs first because GitHub and Forgejo accept the same routes on
 * any hostname.
 * Remote recognition needs its own order because host labels can overlap (`gitea.github.example`).
 */
export const builtInSourceControlDefinitions = makeSourceControlDefinitionRegistry(
  [
    GitHub.definition,
    CursorOrigin.definition,
    GitLab.definition,
    GitCafe.definition,
    Forgejo.definition,
    Bitbucket.definition,
    AzureDevOps.definition,
  ],
  {
    claimChangeRequestUrlsFirst: [
      GitCafe.definition.kind,
      CursorOrigin.definition.kind,
      AzureDevOps.definition.kind,
    ],
    recognizeRemotesIn: [
      GitCafe.definition.kind,
      CursorOrigin.definition.kind,
      Forgejo.definition.kind,
      GitHub.definition.kind,
      GitLab.definition.kind,
      AzureDevOps.definition.kind,
      Bitbucket.definition.kind,
    ],
  },
);
