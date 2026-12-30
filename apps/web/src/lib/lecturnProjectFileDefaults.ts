import {
  LECTURN_PROJECT_FILE_NAME,
  type EnvironmentId,
  type LecturnProjectFile,
  type ProjectReadFileResult,
} from "@lecturn/contracts";
import { parseLecturnProjectFile } from "@lecturn/shared/lecturnProjectFile";
import { executeAtomQuery } from "@lecturn/client-runtime/state/runtime";
import { AsyncResult } from "effect/reactivity";

import {
  getProjectFileQueryAtom,
  resolveProjectFileQueryData,
} from "~/components/files/projectFilesQueryState";
import { appAtomRegistry } from "~/rpc/atomRegistry";

function toLecturnProjectFile(
  environmentId: EnvironmentId,
  workspaceRoot: string,
  result: ProjectReadFileResult | null,
): LecturnProjectFile | null {
  const data = resolveProjectFileQueryData(
    environmentId,
    workspaceRoot,
    LECTURN_PROJECT_FILE_NAME,
    result,
  );
  if (data === null || data.exists === false || data.truncated) return null;
  return parseLecturnProjectFile(data.contents);
}

export async function readLecturnProjectFile(
  environmentId: EnvironmentId,
  workspaceRoot: string,
): Promise<LecturnProjectFile | null> {
  const result = await executeAtomQuery(
    appAtomRegistry,
    getProjectFileQueryAtom(environmentId, workspaceRoot, LECTURN_PROJECT_FILE_NAME),
    { reportDefect: false, reportFailure: false },
  );
  return toLecturnProjectFile(
    environmentId,
    workspaceRoot,
    result._tag === "Success" ? result.value : null,
  );
}

/** The project's lecturn.json from an earlier read, or `undefined` when none has loaded yet. */
export function peekLecturnProjectFile(
  environmentId: EnvironmentId,
  workspaceRoot: string,
): LecturnProjectFile | null | undefined {
  const result = appAtomRegistry.get(
    getProjectFileQueryAtom(environmentId, workspaceRoot, LECTURN_PROJECT_FILE_NAME),
  );
  return AsyncResult.isSuccess(result)
    ? toLecturnProjectFile(environmentId, workspaceRoot, result.value)
    : undefined;
}
