import { thrownErrorMessage } from "@lecturn/client-runtime/errors";
import { isRpcClientError } from "@lecturn/client-runtime/rpc";
import type { OptimisticProjectFile } from "@lecturn/client-runtime/state/projects";
import { type AtomCommandResult, executeAtomQuery } from "@lecturn/client-runtime/state/runtime";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { msg } from "gt-react";
import {
  type EnvironmentId,
  type ProjectListEntriesResult,
  ProjectReadFileError,
  type ProjectReadFileResult,
  ProjectWriteFileError,
  type ProjectWriteFileResult,
  LECTURN_PROJECT_FILE_NAME,
} from "@lecturn/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom } from "effect/reactivity";

import { m, type MessageResolver } from "~/i18n/messages";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { projectEnvironment } from "~/state/projects";
import { useProjectPathSearch } from "~/state/queries";
import { revisionedQuery } from "~/state/revisionedQuery";

const EMPTY_PROJECT_FILE_PATH = "";
const EMPTY_PROJECT_ENTRIES_QUERY_ATOM = Atom.make(
  AsyncResult.initial<ProjectListEntriesResult, never>(false),
);
const EMPTY_PROJECT_FILE_QUERY_ATOM = Atom.make(
  AsyncResult.initial<ProjectReadFileResult, never>(false),
).pipe(Atom.withLabel("project-file-query:empty"));
export function optimisticFileAtom(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
) {
  return projectEnvironment.optimisticFile({ environmentId, cwd, relativePath });
}

// Dirty contents must survive a closed preview, including failed or unauthorized saves.
const unsavedFileMounts = new Map<ReturnType<typeof optimisticFileAtom>, () => void>();

function releaseUnsavedFile(atom: ReturnType<typeof optimisticFileAtom>): void {
  const unmount = unsavedFileMounts.get(atom);
  unsavedFileMounts.delete(atom);
  unmount?.();
}

interface ProjectQueryState<A> {
  readonly data: A | null;
  readonly error: string | null;
  readonly isPending: boolean;
  readonly refresh: () => void;
}

/** The file changed on disk under an unsaved draft, which waits for the user's choice. */
export type ProjectFileConflict = NonNullable<ReturnType<typeof openConflict>>;

interface ProjectFileQueryState extends ProjectQueryState<ProjectReadFileResult> {
  readonly readError: ProjectReadFileError | null;
  readonly isNotFile: boolean;
  readonly isFile: boolean;
  readonly conflict: ProjectFileConflict | null;
}

function getProjectEntriesQueryAtom(
  environmentId: EnvironmentId,
  cwd: string,
  directoryPath?: string,
) {
  return projectEnvironment.listEntries({
    environmentId,
    input: { cwd, ...(directoryPath !== undefined ? { directoryPath } : {}) },
  });
}

export function getProjectFileQueryAtom(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string | null,
  mountScope?: string,
) {
  return projectEnvironment.readFile(
    {
      environmentId,
      input: {
        cwd,
        relativePath: relativePath ?? EMPTY_PROJECT_FILE_PATH,
        ...(relativePath === LECTURN_PROJECT_FILE_NAME ? { allowMissing: true } : {}),
      },
    },
    mountScope,
  );
}

/**
 * `shownVersion` is the version of the contents the edit was made in. The query may already hold
 * newer ones that the editor has not shown.
 */
export function setProjectFileQueryData(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
  contents: string,
  shownVersion: string | undefined,
): void {
  const atom = optimisticFileAtom(environmentId, cwd, relativePath);
  if (!unsavedFileMounts.has(atom)) {
    unsavedFileMounts.set(atom, appAtomRegistry.mount(atom));
  }
  const current = appAtomRegistry.get(atom);
  appAtomRegistry.set(atom, {
    saved: false,
    conflict: current?.saved === false ? current.conflict : undefined,
    unanswered: current?.saved === false ? current.unanswered : undefined,
    data: {
      relativePath,
      contents,
      byteLength: new TextEncoder().encode(contents).byteLength,
      truncated: false,
      version: current ? current.data.version : shownVersion,
    },
  });
}

export function getOptimisticProjectFileQueryData(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
): ProjectReadFileResult | null {
  return appAtomRegistry.get(optimisticFileAtom(environmentId, cwd, relativePath))?.data ?? null;
}

export function getProjectFileContents(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
): string | undefined {
  const optimistic = getOptimisticProjectFileQueryData(environmentId, cwd, relativePath);
  if (optimistic) return optimistic.contents;
  const result = appAtomRegistry.get(getProjectFileQueryAtom(environmentId, cwd, relativePath));
  const data = Option.getOrUndefined(AsyncResult.value(result));
  return data?.exists === false ? undefined : data?.contents;
}

export function getUnsavedProjectFileQueryData(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
): ProjectReadFileResult | null {
  const optimistic = appAtomRegistry.get(optimisticFileAtom(environmentId, cwd, relativePath));
  return !optimistic?.saved ? (optimistic?.data ?? null) : null;
}

export function confirmProjectFileQueryData(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
  contents: string,
): boolean {
  const atom = optimisticFileAtom(environmentId, cwd, relativePath);
  const optimisticFile = appAtomRegistry.get(atom);
  if (optimisticFile?.data.contents !== contents) return false;

  const queryAtom = getProjectFileQueryAtom(environmentId, cwd, relativePath);
  appAtomRegistry.set(atom, {
    ...optimisticFile,
    saved: true,
    confirmingQuery: queryAtom,
  });
  releaseUnsavedFile(atom);
  appAtomRegistry.refresh(queryAtom);
  return true;
}

const isProjectWriteFileError = Schema.is(ProjectWriteFileError);

function fileChangedError(
  result: AtomCommandResult<ProjectWriteFileResult, unknown>,
): ProjectWriteFileError | null {
  const error = failureCause(result);
  return isProjectWriteFileError(error) && error.failure === "file_changed" ? error : null;
}

export function serverDiskError(
  result: AtomCommandResult<ProjectWriteFileResult, unknown>,
): ProjectWriteFileError | null {
  const error = failureCause(result);
  return isProjectWriteFileError(error) && error.serverDiskUnwritable ? error : null;
}

/** What the next write of the draft may replace. Only a server without versions leaves it open. */
export function getProjectFileWriteBase(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
): { readonly version: string | undefined; readonly overwriting: boolean } {
  const draft = appAtomRegistry.get(optimisticFileAtom(environmentId, cwd, relativePath));
  if (draft?.saved !== false) return { version: undefined, overwriting: false };
  // Without a current version the old one stands, so an overwrite is refused and not unchecked.
  return draft.conflict?.overwriting
    ? { version: draft.conflict.currentVersion ?? draft.data.version, overwriting: true }
    : { version: draft.data.version, overwriting: false };
}

/**
 * When the answer to an earlier write was lost, the "change" on disk can be the user's own text.
 * Then bases the draft on it and returns true, and the refused write can be sent again.
 */
export async function adoptUnansweredProjectFileWrite(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
  result: AtomCommandResult<ProjectWriteFileResult, unknown>,
): Promise<boolean> {
  if (fileChangedError(result) === null) return false;
  const atom = optimisticFileAtom(environmentId, cwd, relativePath);
  const refused = appAtomRegistry.get(atom);
  if (refused?.saved !== false || refused.unanswered === undefined) return false;
  const read = await executeAtomQuery(
    appAtomRegistry,
    getProjectFileQueryAtom(environmentId, cwd, relativePath),
    { refresh: true, reportFailure: false },
  );
  // Typing may have moved on during the read.
  const draft = appAtomRegistry.get(atom);
  if (draft?.saved !== false || read._tag !== "Success") return false;
  const { contents, version } = read.value;
  if (version === undefined || contents !== refused.unanswered) return false;
  appAtomRegistry.set(atom, { saved: false, data: { ...draft.data, version } });
  return true;
}

/** Bases the draft on what its write left on disk, or asks the user when the file had changed. */
export function settleProjectFileWrite(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
  contents: string,
  result: AtomCommandResult<ProjectWriteFileResult, unknown>,
): void {
  const atom = optimisticFileAtom(environmentId, cwd, relativePath);
  const draft = appAtomRegistry.get(atom);
  if (draft?.saved !== false) return;
  if (result._tag === "Success") {
    // Typing may have moved on during the write; the next save is still based on this one.
    const { version } = result.value;
    appAtomRegistry.set(atom, { saved: false, data: { ...draft.data, version } });
    return;
  }
  const changed = fileChangedError(result);
  if (changed) {
    const { currentVersion } = changed;
    // A folder in the file's place has no version, and is refused again without a new change.
    const failedOverwrite = currentVersion === undefined ? "not-saved" : "changed-again";
    appAtomRegistry.set(atom, {
      ...draft,
      conflict: draft.conflict ? { currentVersion, failedOverwrite } : { currentVersion },
    });
    appAtomRegistry.refresh(getProjectFileQueryAtom(environmentId, cwd, relativePath));
    return;
  }
  const { conflict } = draft;
  appAtomRegistry.set(atom, {
    ...draft,
    conflict: conflict && {
      currentVersion: conflict.currentVersion,
      failedOverwrite: "not-saved",
    },
    // Other failures were answered, or never left this device.
    unanswered: isRpcClientError(failureCause(result)) ? contents : draft.unanswered,
  });
}

function openConflict(file: OptimisticProjectFile | null) {
  const conflict = file?.saved === false ? file.conflict : undefined;
  return conflict && !conflict.overwriting ? conflict : null;
}

/** Whether a draft waits for the user to choose between it and the changed file. */
export function hasProjectFileConflict(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
): boolean {
  const file = appAtomRegistry.get(optimisticFileAtom(environmentId, cwd, relativePath));
  return openConflict(file) !== null;
}

/** Lets the draft replace the file as the user was told about it, and nothing newer. */
export function overwriteConflictedProjectFile(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
): void {
  const atom = optimisticFileAtom(environmentId, cwd, relativePath);
  const draft = appAtomRegistry.get(atom);
  if (draft?.saved !== false || !draft.conflict) return;
  appAtomRegistry.set(atom, { ...draft, conflict: { ...draft.conflict, overwriting: true } });
}

export function resolveProjectFileQueryData(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string | null,
  data: ProjectReadFileResult | null,
): ProjectReadFileResult | null {
  if (relativePath === null) return data;
  return appAtomRegistry.get(optimisticFileAtom(environmentId, cwd, relativePath))?.data ?? data;
}

export function clearProjectFileQueryData(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string,
): void {
  const atom = optimisticFileAtom(environmentId, cwd, relativePath);
  appAtomRegistry.set(atom, null);
  releaseUnsavedFile(atom);
}

function failureCause<A>(result: AsyncResult.AsyncResult<A, unknown>): unknown {
  return result._tag === "Failure" ? Cause.squash(result.cause) : null;
}

function errorMessage(cause: unknown, resolve: MessageResolver): string | null {
  if (cause === null) return null;
  return thrownErrorMessage(cause, resolve) ?? resolve(msg("Workspace query failed."));
}

const isProjectReadFileError = Schema.is(ProjectReadFileError);

/** `revision` is the workspace mutation id; a new one refetches the listing. */
export function useProjectEntriesQuery(
  environmentId: EnvironmentId,
  cwd: string,
  directoryPath?: string,
  revision?: string | null,
  resolve: MessageResolver = m,
): ProjectQueryState<ProjectListEntriesResult> {
  const fileAccess = useFilesystemReadAccess(environmentId, resolve);
  const { canReadFiles } = fileAccess;
  const atom = canReadFiles
    ? getProjectEntriesQueryAtom(environmentId, cwd, directoryPath)
    : EMPTY_PROJECT_ENTRIES_QUERY_ATOM;
  const result = useAtomValue(revisionedQuery(atom, canReadFiles ? revision : undefined));
  const refreshAtom = useAtomRefresh(atom);
  const refresh = () => refreshAtom();
  return {
    data: AsyncResult.getOrElse(result, () => null),
    error: fileAccess.isPending
      ? null
      : canReadFiles
        ? errorMessage(failureCause(result), resolve)
        : (fileAccess.error ?? resolve(msg("This connection cannot read host files."))),
    isPending: fileAccess.isPending || result.waiting,
    refresh,
  };
}

/** Empty queries return frecency-ranked files without transferring the full workspace listing. */
export function useProjectFilePickerQuery(
  environmentId: EnvironmentId,
  cwd: string,
  query: string,
  limit: number,
  options?: { readonly imageOnly?: boolean },
  resolve: MessageResolver = m,
) {
  const search = useProjectPathSearch(
    {
      environmentId,
      cwd,
      query,
      kind: "file",
      ...(options?.imageOnly ? { imageOnly: true } : {}),
    },
    limit,
    { allowEmptyQuery: true },
    resolve,
  );

  return {
    entries: search.isPending ? [] : search.entries,
    error: search.error,
    isPending: search.isPending,
    matchedQuery: search.searchedQuery,
  };
}

export function useProjectFileQuery(
  environmentId: EnvironmentId,
  cwd: string,
  relativePath: string | null,
  enabled = true,
  resolve: MessageResolver = m,
): ProjectFileQueryState {
  // Read media-like paths too; a failed read is how folders with those names are detected.
  const fileAccess = useFilesystemReadAccess(environmentId, resolve);
  const { canReadFiles } = fileAccess;
  const isQueryEnabled = enabled;
  const atom =
    enabled && canReadFiles
      ? getProjectFileQueryAtom(environmentId, cwd, relativePath)
      : EMPTY_PROJECT_FILE_QUERY_ATOM;
  const result = useAtomValue(atom);
  const refreshAtom = useAtomRefresh(atom);
  const refresh = () => refreshAtom();
  const cause = failureCause(result);
  const readError = isProjectReadFileError(cause) ? cause : null;
  // Other failed refreshes keep the last contents, but a path that is gone has none.
  const isGone = readError?.operation === "realpath-target";
  const readData = isGone ? null : AsyncResult.getOrElse(result, () => null);
  const isMissing = readData?.exists === false;
  const optimisticResult = useAtomValue(
    optimisticFileAtom(environmentId, cwd, relativePath ?? EMPTY_PROJECT_FILE_PATH),
  );
  const optimisticFile = relativePath === null ? null : optimisticResult;
  const data = canReadFiles ? (optimisticFile?.data ?? (isMissing ? null : readData)) : null;
  const isNotFile = readError?.failure === "path_not_file";

  return {
    data,
    error:
      !isQueryEnabled || fileAccess.isPending
        ? null
        : canReadFiles
          ? isMissing && !optimisticFile
            ? resolve(msg("''{path}'' does not exist.", { path: relativePath }))
            : errorMessage(cause, resolve)
          : (fileAccess.error ?? resolve(msg("This connection cannot read host files."))),
    isPending: isQueryEnabled && (fileAccess.isPending || result.waiting),
    readError,
    isNotFile,
    // A folder error overrides cached contents retained across failed refreshes.
    isFile: !isNotFile && (data !== null || readError?.failure === "binary_file"),
    conflict: openConflict(optimisticFile),
    refresh,
  };
}
