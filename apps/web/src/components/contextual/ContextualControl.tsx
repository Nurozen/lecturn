import { randomUUID } from "../../lib/utils";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";
import type { EnvironmentId, ThreadId } from "@lecturn/contracts";
import { LibraryIcon } from "lucide-react";
import { contextualStateLabel } from "@lecturn/client-runtime/state/contextual";
import { squashAtomCommandFailure } from "@lecturn/client-runtime/state/runtime";
import {
  contextualEnvironment,
  contextualErrorMessage,
  useContextualAccess,
  useContextualAvailable,
} from "../../state/contextual";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
} from "../ui/dialog";
import { ComposerControl } from "../chat/ComposerControl";
import { composerFloatingLayerProps } from "../chat/composerEventScope";
import { useComposerMenuState } from "../chat/useComposerMenuState";
import { ContextualHostSettings } from "./ContextualHostSettings";
import { ContextualProjectSettings } from "./ContextualProjectSettings";
import { CONTEXTUAL_NAME } from "./contextualLabels";
import { isEmbedLocation } from "../../embed/embedAuth";

export function ContextualControl({
  environmentId,
  threadId,
  size = "sm",
  hidden = false,
}: {
  environmentId: EnvironmentId;
  /** Null until the server has the thread; an earlier read answers not-found and sticks. */
  threadId: ThreadId | null;
  size?: "sm" | "xs";
  hidden?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const available = useContextualAvailable(environmentId);
  const access = useContextualAccess(environmentId);
  const status = useEnvironmentQuery(
    available && threadId !== null
      ? contextualEnvironment.status({ environmentId, input: { threadId } })
      : null,
  );
  const update = useAtomCommand(contextualEnvironment.updateThreadSettings, {
    reportFailure: false,
  });
  const refresh = useAtomCommand(contextualEnvironment.refresh, { reportFailure: false });
  const [open, setOpen] = useComposerMenuState(hidden);
  const [manage, setManage] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const data = status.data;
  async function toggle(
    enabled: boolean,
    sourceIdsOverride?: NonNullable<typeof data>["thread"]["sourceIds"],
  ) {
    const sourceIds = sourceIdsOverride === undefined ? data?.thread.sourceIds : sourceIdsOverride;
    if (!data || !sourceIds || threadId === null || !access.operate || busy) return;
    setBusy(true);
    setError(null);
    const attempt = async () => {
      const r = await update({
        environmentId,
        input: { threadId, expectedRevision: data.thread.revision, enabled, sourceIds },
      });
      if (r._tag === "Failure") setError(contextualErrorMessage(squashAtomCommandFailure(r)));
    };
    return await attempt().finally(() => {
      setBusy(false);
    });
  }
  async function refreshContext() {
    if (!data || threadId === null || !access.operate || busy) return;
    setBusy(true);
    setError(null);
    const attempt = async () => {
      const r = await refresh({
        environmentId,
        input: { threadId, expectedRevision: data.thread.revision, actionId: randomUUID() },
      });
      if (r._tag === "Failure") setError(contextualErrorMessage(squashAtomCommandFailure(r)));
    };
    return await attempt().finally(() => {
      setBusy(false);
    });
  }
  if (!available) return null;
  return (
    <>
      <Menu open={open} onOpenChange={setOpen}>
        <MenuTrigger
          render={
            <ComposerControl
              size={size}
              disabled={!data}
              aria-label={data?.thread.enabled ? gt("Contextual on") : gt("Contextual off")}
            />
          }
        >
          <LibraryIcon className="size-3.5" />
          <span data-composer-control-label>
            {data?.thread.enabled ? gt("Contextual · On") : gt("Contextual · Off")}
          </span>
        </MenuTrigger>
        <MenuPopup align="start" {...composerFloatingLayerProps}>
          <MenuCheckboxItem
            checked={data?.thread.enabled ?? false}
            disabled={!access.operate || busy || !data}
            onCheckedChange={(value) => void toggle(value)}
          >
            <T>Use Contextual</T>
          </MenuCheckboxItem>
          <div className="max-w-72 px-2 py-2 text-xs text-muted-foreground">
            <p>
              {data
                ? contextualStateLabel(data.effective, m)
                : (status.error ?? gt("Loading context status…"))}
            </p>
            <p className="mt-1">
              {data
                ? gt(
                    "{state, select, running {Collection on {host}: running. Paused collection keeps the permitted archive usable.} paused {Collection on {host}: paused. Paused collection keeps the permitted archive usable.} other {Collection on {host}: unavailable. Paused collection keeps the permitted archive usable.}}",
                    { state: data.effective.collectionState, host: data.hostName },
                  )
                : gt(
                    "Collection on this host: unavailable. Paused collection keeps the permitted archive usable.",
                  )}
            </p>
          </div>
          <MenuSeparator />
          <div className="px-2 py-1 text-xs font-medium text-muted-foreground">
            <T>Project sources</T>
          </div>
          {data?.project.sourceIds.map((id) => (
            <MenuCheckboxItem
              key={id}
              checked={data.thread.sourceIds.includes(id)}
              disabled={!access.operate || busy}
              onCheckedChange={(checked) =>
                void toggle(
                  data.thread.enabled,
                  checked
                    ? [...data.thread.sourceIds, id]
                    : data.thread.sourceIds.filter((source) => source !== id),
                )
              }
            >
              {data.permittedSources?.find((source) => source.id === id)?.label ??
                (id.startsWith("decisions:") ? gt("Saved Decisions") : id)}
            </MenuCheckboxItem>
          ))}
          {!data?.project.sourceIds.length ? (
            <div className="px-2 py-1 text-xs text-muted-foreground">
              <T>No sources selected</T>
            </div>
          ) : null}
          <MenuSeparator />
          <MenuItem
            disabled={!access.operate || busy || !data?.thread.enabled}
            onClick={() => void refreshContext()}
          >
            <T>Refresh context for next message</T>
          </MenuItem>
          {/* Sources are host-wide settings, which an embedded chat cannot reach. */}
          {isEmbedLocation() ? null : (
            <MenuItem onClick={() => setManage(true)}>
              <T>Manage sources…</T>
            </MenuItem>
          )}
          {error ? (
            <p role="alert" className="max-w-72 px-2 py-1 text-xs text-destructive">
              {error}
            </p>
          ) : null}
          {!access.operate ? (
            <p className="max-w-72 px-2 py-1 text-xs text-muted-foreground">
              {isEmbedLocation()
                ? gt("Change Contextual for this thread in Lecturn.")
                : gt("This connection has read-only thread access.")}
            </p>
          ) : null}
        </MenuPopup>
      </Menu>
      <Dialog open={manage} onOpenChange={setManage}>
        <DialogPopup className="max-w-3xl" {...composerFloatingLayerProps}>
          <DialogHeader>
            <DialogTitle>{CONTEXTUAL_NAME}</DialogTitle>
            <DialogDescription>
              {data
                ? gt("Sources and collection belong to {host}.", { host: data.hostName })
                : gt("Sources and collection belong to the selected host.")}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-6">
              {data ? (
                <ContextualProjectSettings
                  environmentId={environmentId}
                  projectId={data.project.projectId}
                />
              ) : null}
              <ContextualHostSettings environmentId={environmentId} />
            </div>
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </>
  );
}
