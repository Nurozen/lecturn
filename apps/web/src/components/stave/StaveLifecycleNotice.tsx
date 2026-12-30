import { staveUnsupportedOperation } from "./staveCompatibility.logic";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";
import type {
  EnvironmentId,
  ProjectId,
  StaveLifecycleActionOperation,
  StaveProjectInfo,
  StaveProjectNotice,
} from "@lecturn/contracts";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useStaveFeatureAvailable } from "../../state/stave";
import { Button } from "../ui/button";
import { canForceStaveOperation } from "./staveConfirm.logic";
import { StaveConfirmDialog } from "./StaveConfirmDialog";
import { lifecycleNoticeDescription, lifecycleOperation } from "./staveLifecycle.logic";

export function StaveLifecycleNotice({
  environmentId,
  projectId,
  workspaceRoot,
  stave,
  notice,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  workspaceRoot: string;
  stave: StaveProjectInfo;
  notice: StaveProjectNotice;
}) {
  const gt = useGT();
  const m = useMessages();
  const settings = useEnvironmentSettings(environmentId);
  const feature = useStaveFeatureAvailable(environmentId);
  const [operation, setOperation] = useState<StaveLifecycleActionOperation | null>(null);
  const archiveNow = lifecycleOperation({
    projectId,
    workspaceRoot,
    createdAt: stave.createdAt,
    action: "archiveNow",
    policy: settings.stave.lifecycle,
  });
  // A saga member leaves its saga as part of the reviewed archive.
  const archive =
    archiveNow && stave.memberOf ? { ...archiveNow, sagaRemoveConfirmed: true } : archiveNow;
  const keep = lifecycleOperation({
    projectId,
    workspaceRoot,
    createdAt: stave.createdAt,
    action: "keep",
    policy: settings.stave.lifecycle,
  })!;
  const mutable =
    feature.available &&
    stave.state !== "archived" &&
    archive !== null &&
    staveUnsupportedOperation(feature.status.data, archive, stave.isSaga) === null;
  return (
    <div
      className="mx-3 mb-3 space-y-2 rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm"
      role="status"
    >
      <p>{lifecycleNoticeDescription(notice, settings.stave.lifecycle, m)}</p>
      {!stave.createdAt ? (
        <p className="text-xs text-muted-foreground">
          <T>
            This legacy manifest has no creation stamp. Repair the manifest before running cleanup;
            Keep is still available.
          </T>
        </p>
      ) : null}
      {!feature.available ? (
        <p className="text-xs text-muted-foreground">
          <T>Enable Stave and configure a runnable binary to resume cleanup.</T>
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={!mutable || archive === null}
          onClick={() => setOperation(archive)}
        >
          <T>Archive now</T>
        </Button>
        {archive && canForceStaveOperation(archive, notice.code) ? (
          <Button
            size="sm"
            variant="destructive-outline"
            disabled={!mutable}
            onClick={() => setOperation({ ...archive, force: true })}
          >
            <T>Review forced archive</T>
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="outline"
          disabled={!feature.supported}
          onClick={() => setOperation(keep)}
        >
          {gt("Keep", { $context: "keep the Stave space instead of archiving it" })}
        </Button>
      </div>
      {operation ? (
        <StaveConfirmDialog
          environmentId={environmentId}
          operation={operation}
          lifecycleIsSaga={stave.isSaga}
          title={
            operation.action === "keep"
              ? gt("Keep space")
              : stave.memberOf
                ? gt("Archive space and leave saga {saga}", { saga: stave.memberOf })
                : gt("Archive space")
          }
          onClose={() => setOperation(null)}
          onFinished={() => {}}
        />
      ) : null}
    </div>
  );
}
