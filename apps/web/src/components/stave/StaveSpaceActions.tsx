import { useSettingsAccountGlass } from "../settings/useSettingsAccountGlass";
import { useEnvironmentScope } from "../../state/session";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type StaveOperation,
  type StaveProjectInfo,
  type StaveRepoEntry,
} from "@lecturn/contracts";
import { msg, T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { isValidStaveSpaceId } from "@lecturn/shared/stave";
import type { MessageResolver } from "../../i18n/messages";
import { staveUnsupportedOperation } from "./staveCompatibility.logic";
import { staveRepos, staveSpaces, useStaveStatus } from "../../state/stave";
import { useEnvironmentQuery } from "../../state/query";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Dialog, DialogPopup, DialogHeader, DialogTitle, DialogFooter } from "../ui/dialog";
import { StaveConfirmDialog } from "./StaveConfirmDialog";
import {
  staveArchiveSpaceConfirmation,
  useStaveArchiveLanding,
  type StaveSpaceConfirmation,
} from "./staveSpaceLifecycle";

type Editor = { kind: "add" } | { kind: "retarget"; repo: StaveRepoEntry } | { kind: "memory" };

const REPO_MODE_LABELS: Record<string, string> = {
  edit: msg("edit", { $context: "mode of a repository in a Stave space" }),
  reference: msg("reference", { $context: "mode of a repository in a Stave space" }),
};

function repoModeLabel(mode: string, resolve: MessageResolver): string {
  return Object.hasOwn(REPO_MODE_LABELS, mode) ? resolve(REPO_MODE_LABELS[mode]!) : mode;
}

/** Edits stay bound to the manifest incarnation visible when the dialog opens. */
export function StaveSpaceActions({
  environmentId,
  workspaceRoot,
  stave,
  onFinished,
}: {
  environmentId: EnvironmentId;
  workspaceRoot: string;
  stave: StaveProjectInfo;
  onFinished: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [editor, setEditor] = useState<Editor | null>(null);
  const [confirmation, setConfirmation] = useState<StaveSpaceConfirmation | null>(null);
  const landAfterArchive = useStaveArchiveLanding();
  const [referencesOnly, setReferencesOnly] = useState(false);
  const scope = { workspaceRoot, expectedManifestCreatedAt: stave.createdAt };
  const bound = stave.createdAt !== undefined;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const locked = !bound || !canOperate;
  const status = useStaveStatus(environmentId);
  const unsupported = (kind: StaveOperation["kind"]) =>
    staveUnsupportedOperation(status.data, kind) !== null;
  const archived = stave.state === "archived";
  const saga = stave.isSaga || stave.kind === "saga";
  const confirm = (title: string, operation: StaveOperation) =>
    setConfirmation({ title, operation });
  return (
    <div className="flex flex-col gap-4 px-3 pb-4 sm:px-4">
      {!bound ? (
        <p className="text-xs text-muted-foreground">
          <T>
            This legacy manifest has no creation timestamp. Repair it with Stave before changing
            this space here.
          </T>
        </p>
      ) : null}
      {archived ? (
        <p className="text-sm text-muted-foreground">
          <T>This space is archived. Restore it from New project → Stave.</T>
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={locked || unsupported("addRepo")}
              onClick={() => setEditor({ kind: "add" })}
            >
              {saga ? gt("Add reference repo") : gt("Add repo")}
            </Button>
            {!saga ? (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={locked || unsupported("syncSpace")}
                  onClick={() =>
                    confirm(gt("Sync space"), { kind: "syncSpace", ...scope, referencesOnly })
                  }
                >
                  {gt("Sync", { $context: "verb, syncs a Stave space" })}
                </Button>
                <Label size="sm" className="flex items-center">
                  <Checkbox
                    data-lecturn-hover
                    checked={referencesOnly}
                    onCheckedChange={(value) => setReferencesOnly(value === true)}
                  />
                  <T>References only</T>
                </Label>
              </>
            ) : null}
          </div>
          {stave.repos.map((repo) => (
            <div
              key={`${repo.mode}:${repo.name}`}
              className="flex flex-wrap items-center gap-2 text-xs"
            >
              <span className="mr-auto font-mono">
                {repo.name}{" "}
                <span className="text-muted-foreground">({repoModeLabel(repo.mode, m)})</span>
              </span>
              {repo.mode === "edit" ? (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={locked || unsupported("retarget")}
                  onClick={() => setEditor({ kind: "retarget", repo })}
                >
                  {gt("Retarget", { $context: "verb, changes the base of a repository" })}
                </Button>
              ) : null}
              <Button
                size="xs"
                variant="destructive-outline"
                disabled={locked || unsupported("removeRepo")}
                onClick={() =>
                  confirm(
                    gt("Remove {repo} ({mode})", {
                      repo: repo.name,
                      mode: repoModeLabel(repo.mode, m),
                    }),
                    {
                      kind: "removeRepo",
                      ...scope,
                      repo: repo.name,
                      mode: repo.mode,
                      force: false,
                    },
                  )
                }
              >
                {gt("Remove", { $context: "verb, removes a repository from a Stave space" })}
              </Button>
            </div>
          ))}
          <div className="flex flex-col gap-2 border-t pt-3">
            <Button
              className="self-start"
              size="sm"
              variant="outline"
              disabled={locked || unsupported("memoryAttach")}
              onClick={() => setEditor({ kind: "memory" })}
            >
              <T>Attach memory</T>
            </Button>
            {stave.memories.map((memory) => (
              <div key={memory.name} className="flex flex-wrap items-center gap-2 text-xs">
                <span className="mr-auto font-mono">{memory.name}</span>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={locked || unsupported("memoryDetach")}
                  onClick={() =>
                    confirm(gt("Detach {memory}", { memory: memory.name }), {
                      kind: "memoryDetach",
                      ...scope,
                      alias: memory.name,
                      fate: "keep",
                    })
                  }
                >
                  <T>Detach and keep</T>
                </Button>
                {memory.owned ? (
                  <Button
                    size="xs"
                    variant="destructive-outline"
                    disabled={locked || unsupported("memoryDetach")}
                    onClick={() =>
                      confirm(gt("Destroy {memory}", { memory: memory.name }), {
                        kind: "memoryDetach",
                        ...scope,
                        alias: memory.name,
                        fate: "destroy",
                      })
                    }
                  >
                    <T>Detach and destroy</T>
                  </Button>
                ) : null}
              </div>
            ))}
          </div>
          {!saga ? (
            <div className="flex flex-wrap gap-2 border-t pt-3">
              <Button
                size="sm"
                variant="outline"
                disabled={locked || unsupported("archiveSpace")}
                onClick={() =>
                  setConfirmation(staveArchiveSpaceConfirmation(workspaceRoot, stave, m))
                }
              >
                <T>Archive space</T>
              </Button>
              <Button
                size="sm"
                variant="destructive-outline"
                disabled={locked || unsupported("destroySpace")}
                onClick={() =>
                  confirm(gt("Destroy space"), {
                    kind: "destroySpace",
                    ...scope,
                    force: false,
                    memory: "keep",
                  })
                }
              >
                <T>Destroy space</T>
              </Button>
            </div>
          ) : null}
        </>
      )}
      {editor ? (
        <SpaceEditDialog
          key={JSON.stringify(editor)}
          scope={scope}
          environmentId={environmentId}
          editor={editor}
          referencesOnly={saga}
          onClose={() => setEditor(null)}
          onReview={(operation, title) => {
            setEditor(null);
            confirm(title, operation);
          }}
        />
      ) : null}
      {confirmation ? (
        <StaveConfirmDialog
          environmentId={environmentId}
          title={confirmation.title}
          operation={confirmation.operation}
          onClose={() => setConfirmation(null)}
          // Archive leaves this page the way the sidebar entry does; other edits
          // stay on the space and keep the result open.
          onFinished={
            confirmation.operation.kind === "archiveSpace"
              ? () => landAfterArchive({ environmentId, sagaId: confirmation.sagaId })
              : onFinished
          }
          closeOnFinish={confirmation.operation.kind === "archiveSpace"}
        />
      ) : null}
    </div>
  );
}

function SpaceEditDialog({
  environmentId,
  scope,
  editor,
  referencesOnly,
  onClose,
  onReview,
}: {
  environmentId: EnvironmentId;
  scope: { workspaceRoot: string; expectedManifestCreatedAt: string | undefined };
  editor: Editor;
  referencesOnly: boolean;
  onClose: () => void;
  onReview: (operation: StaveOperation, title: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const glass = useSettingsAccountGlass(environmentId);
  const repos = useEnvironmentQuery(
    editor.kind === "add" ? staveRepos({ environmentId, input: {} }) : null,
  );
  const spaces = useEnvironmentQuery(
    editor.kind === "memory"
      ? null
      : staveSpaces({ environmentId, input: { includeArchived: false } }),
  );
  const [repo, setRepo] = useState(editor.kind === "retarget" ? editor.repo.name : "");
  const [mode, setMode] = useState<"edit" | "reference">(referencesOnly ? "reference" : "edit");
  const [base, setBase] = useState("");
  const [branch, setBranch] = useState("");
  const [memory, setMemory] = useState(".");
  const [noFetch, setNoFetch] = useState(false);
  const [linkMemory, setLinkMemory] = useState(false);
  const title =
    editor.kind === "add"
      ? gt("Add repo")
      : editor.kind === "memory"
        ? gt("Attach memory")
        : gt("Retarget {repo}", { repo });
  const valid =
    editor.kind === "memory"
      ? memory.trim().length > 0
      : isValidStaveSpaceId(repo) && (editor.kind !== "retarget" || base.trim().length > 0);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup {...glass} surface="glass" className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-4 px-6 pb-6">
          {editor.kind === "memory" ? (
            <Label className="flex flex-col">
              <T>Memory store</T>
              <Input
                value={memory}
                onChange={(event) => setMemory(event.target.value)}
                placeholder={gt(". or provider:store", {
                  $context: "placeholder; the dot and provider:store are typed literally",
                })}
              />
              <span className="text-xs text-muted-foreground">
                <T>Use . for a fresh store, or enter an existing provider:store.</T>
              </span>
            </Label>
          ) : (
            <>
              {editor.kind === "add" ? (
                <>
                  <Label className="flex flex-col">
                    <T>Registered repo</T>
                    <Input
                      list="stave-edit-repos"
                      value={repo}
                      onChange={(event) => setRepo(event.target.value)}
                    />
                    <datalist id="stave-edit-repos">
                      {repos.data?.map((row) => (
                        <option key={row.name} value={row.name} />
                      ))}
                    </datalist>
                  </Label>
                  <Label className="flex flex-col">
                    {gt("Mode", { $context: "how a Stave space uses a repository" })}
                    <Select
                      value={mode}
                      onValueChange={(value) => {
                        if (value === "reference" || (value === "edit" && !referencesOnly))
                          setMode(value);
                      }}
                    >
                      <SelectTrigger data-lecturn-hover>
                        <SelectValue>{() => repoModeLabel(mode, m)}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        {!referencesOnly ? (
                          <SelectItem data-lecturn-hover value="edit">
                            {gt("Editable", { $context: "mode of a repository in a Stave space" })}
                          </SelectItem>
                        ) : null}
                        <SelectItem data-lecturn-hover value="reference">
                          {gt("Reference", { $context: "mode of a repository in a Stave space" })}
                        </SelectItem>
                      </SelectPopup>
                    </Select>
                  </Label>
                </>
              ) : null}
              <Label className="flex flex-col">
                {mode === "reference"
                  ? gt("Ref (optional)", { $context: "git ref" })
                  : editor.kind === "retarget"
                    ? gt("New base", { $context: "git base branch" })
                    : gt("Base (optional)", { $context: "git base branch" })}
                <Input
                  list="stave-edit-bases"
                  value={base}
                  onChange={(event) => setBase(event.target.value)}
                  placeholder={gt("main or space:existing-space", {
                    $context: "placeholder; main and space:existing-space are typed literally",
                  })}
                />
                <datalist id="stave-edit-bases">
                  {spaces.data?.map((space) => (
                    <option key={space.path} value={`space:${space.logicalId ?? space.id}`} />
                  ))}
                </datalist>
              </Label>
              {editor.kind === "add" ? (
                <>
                  {mode === "edit" ? (
                    <Label className="flex flex-col">
                      {gt("Branch (optional)", { $context: "git branch" })}
                      <Input value={branch} onChange={(event) => setBranch(event.target.value)} />
                    </Label>
                  ) : (
                    <Label className="flex items-center">
                      <Checkbox
                        data-lecturn-hover
                        checked={linkMemory}
                        onCheckedChange={(value) => setLinkMemory(value === true)}
                      />
                      <T>Link reference memory</T>
                    </Label>
                  )}
                  <Label className="flex items-center">
                    <Checkbox
                      data-lecturn-hover
                      checked={noFetch}
                      onCheckedChange={(value) => setNoFetch(value === true)}
                    />
                    <T>Use cached refs without fetching</T>
                  </Label>
                </>
              ) : null}
            </>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button
            disabled={!valid}
            onClick={() => {
              if (!valid) return;
              if (editor.kind === "memory")
                onReview(
                  { kind: "memoryAttach", ...scope, specs: [{ spec: memory.trim() }] },
                  title,
                );
              else if (editor.kind === "retarget")
                onReview({ kind: "retarget", ...scope, repo, base: base.trim() }, title);
              else
                onReview(
                  {
                    kind: "addRepo",
                    ...scope,
                    repo,
                    mode,
                    ...(base.trim() ? { base: base.trim() } : {}),
                    ...(mode === "edit" && branch.trim() ? { branch: branch.trim() } : {}),
                    noFetch,
                    linkMemory: mode === "reference" && linkMemory,
                  },
                  title,
                );
            }}
          >
            <T>Review plan</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
