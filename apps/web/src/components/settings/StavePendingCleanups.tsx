import { msg, T, useGT, useMessages } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import { staveUnsupportedOperation } from "../stave/staveCompatibility.logic";
import { useEffect, useState } from "react";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type StaveLifecycleActionOperation,
  type StavePendingCleanup,
} from "@lecturn/contracts";
import { usePrimarySettings } from "../../hooks/useSettings";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { useStaveFeatureAvailable } from "../../state/stave";
import { subscribeStaveMutation } from "../../staveMutation";
import { Button } from "../ui/button";
import { StaveConfirmDialog } from "../stave/StaveConfirmDialog";
import { canForceStaveOperation } from "../stave/staveConfirm.logic";
import { lifecycleOperation } from "../stave/staveLifecycle.logic";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/** `msg()` labels; a newer server's value shows as its own words. */
const DISPOSITION_LABELS: ReadonlyMap<string, string> = new Map([
  ["refused", msg("refused", { $context: "state of a Stave cleanup" })],
  ["pending_archive", msg("pending archive", { $context: "state of a Stave cleanup" })],
  ["pending_destroy", msg("pending destroy", { $context: "state of a Stave cleanup" })],
  ["restoring", msg("restoring", { $context: "state of a Stave cleanup" })],
]);

function dispositionLabel(disposition: string, resolve: MessageResolver): string {
  const label = DISPOSITION_LABELS.get(disposition);
  return label === undefined ? disposition.replaceAll("_", " ") : resolve(label);
}

export function StavePendingCleanups() {
  const gt = useGT();
  const m = useMessages();
  const searchableSetting = useSearchableSetting();
  const environmentId = usePrimaryEnvironmentId();
  const settings = usePrimarySettings();
  const { status, available, supported } = useStaveFeatureAvailable(environmentId);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [confirmation, setConfirmation] = useState<{
    environmentId: EnvironmentId;
    operation: StaveLifecycleActionOperation;
  } | null>(null);
  const refresh = status.refresh;
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- polls pending Stave cleanups on a timer and refetches when the Stave mutation bus reports this environment
  useEffect(() => {
    if (environmentId === null) return;
    refresh();
    const timer = setInterval(refresh, 15_000);
    const unsubscribe = subscribeStaveMutation((changed) => {
      if (changed === environmentId) refresh();
    });
    return () => {
      clearInterval(timer);
      unsubscribe();
    };
  }, [environmentId, refresh]);
  const choose = (
    row: StavePendingCleanup,
    action: StaveLifecycleActionOperation["action"],
    force = false,
  ) => {
    if (environmentId === null) return;
    const operation = lifecycleOperation({
      projectId: row.projectId,
      workspaceRoot: row.workspaceRoot,
      createdAt: row.manifestCreatedAt,
      action,
      force,
      policy: settings.stave.lifecycle,
    });
    if (operation) setConfirmation({ environmentId, operation });
  };
  return (
    <SettingsRow
      {...searchableSetting("stave-pending-cleanups")}
      description={gt(
        "Cleanup remaining after projects were removed. Refusals survive a server restart; retries require your review.",
      )}
    >
      <div className="space-y-3 pb-3">
        {status.error ? (
          <p role="alert" className="text-sm text-muted-foreground">
            <T>Pending cleanups could not be refreshed.</T>{" "}
            <Button size="sm" variant="outline" onClick={refresh}>
              <T>Refresh</T>
            </Button>
          </p>
        ) : null}
        {status.data?.pendingCleanups.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            <T>No pending cleanups.</T>
          </p>
        ) : null}
        {status.data?.pendingCleanups.map((row) => {
          const retry = lifecycleOperation({
            projectId: row.projectId,
            workspaceRoot: row.workspaceRoot,
            createdAt: row.manifestCreatedAt,
            action: "retry",
            policy: settings.stave.lifecycle,
          });
          return (
            <div
              key={`${environmentId}:${row.projectId}:${row.workspaceRoot}:${row.manifestCreatedAt}`}
              className="space-y-2 rounded-lg border p-3 text-sm"
            >
              <p className="font-medium">{row.spaceId ?? gt("Unidentified space")}</p>
              <p className="break-all font-mono text-xs text-muted-foreground">
                {row.workspaceRoot}
              </p>
              <p>{row.refusalMessage ?? row.refusalCode ?? dispositionLabel(row.disposition, m)}</p>
              {!row.manifestCreatedAt ? (
                <p className="text-xs text-muted-foreground">
                  <T>
                    No recorded creation stamp. Repair the manifest and cleanup record before
                    retrying. You can dismiss this record and leave its files in place.
                  </T>
                </p>
              ) : null}
              {settings.stave.lifecycle.onProjectDelete === "keep" ? (
                <p className="text-xs text-muted-foreground">
                  <T>
                    The current deletion policy keeps spaces. Dismiss this record to leave the files
                    in place.
                  </T>
                </p>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={
                    !canOperate ||
                    !available ||
                    retry === null ||
                    staveUnsupportedOperation(status.data, retry) !== null
                  }
                  onClick={() => choose(row, "retry")}
                >
                  {row.refusalCode === "saga_member" && retry?.target === "destroy"
                    ? gt("Review removal from saga and destroy")
                    : gt("Retry cleanup")}
                </Button>
                {retry && canForceStaveOperation(retry, row.refusalCode ?? undefined) ? (
                  <Button
                    size="sm"
                    variant="destructive-outline"
                    disabled={
                      !canOperate ||
                      !available ||
                      staveUnsupportedOperation(status.data, retry) !== null
                    }
                    onClick={() => choose(row, "retry", true)}
                  >
                    <T>Review forced cleanup</T>
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!canOperate || !supported}
                  onClick={() => choose(row, "dismiss")}
                >
                  <T>Dismiss</T>
                </Button>
              </div>
            </div>
          );
        })}
      </div>
      {confirmation ? (
        <StaveConfirmDialog
          key={`${confirmation.environmentId}:${JSON.stringify(confirmation.operation)}`}
          environmentId={confirmation.environmentId}
          operation={confirmation.operation}
          title={
            confirmation.operation.action === "dismiss"
              ? gt("Dismiss cleanup")
              : gt("Retry cleanup")
          }
          onClose={() => setConfirmation(null)}
          onFinished={() => {}}
        />
      ) : null}
    </SettingsRow>
  );
}
