import { resolveProviderInstanceDisplayName } from "@lecturn/client-runtime/state/provider-instance-display";
import { ProviderInstanceId, type EnvironmentId } from "@lecturn/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useMemo, useState } from "react";

import { externalSessionsEnvironment } from "../../state/externalSessions";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import {
  IMPORT_SESSION_LIST_LIMIT,
  IMPORT_SESSION_TRUNCATED_NOTE,
  mergeExternalSessionResults,
  type ExternalSessionsInstanceResult,
} from "./thread-import";
import { useThreadImportAvailability } from "./use-import-thread";

/**
 * Lists every import-capable instance's sessions once per screen visit and scope (a Codex list
 * spawns a process server-side). `cwd` narrows it to one folder; null lists the whole machine.
 */
export function useExternalSessionListing(environmentId: EnvironmentId | null, cwd: string | null) {
  const gt = useGT();
  const m = useMessages();
  const availability = useThreadImportAvailability(environmentId);
  const listSessions = useAtomQueryRunner(externalSessionsEnvironment.list, {
    reportFailure: false,
    reportDefect: false,
  });
  const instances = availability.available ? availability.providers : null;
  const providerLabelById = useMemo(
    () =>
      new Map<ProviderInstanceId, string>(
        instances?.map(
          (instance) =>
            [instance.instanceId, resolveProviderInstanceDisplayName(instance)] as const,
        ),
      ),
    [instances],
  );
  // Text, not an array: each answer renders again, and an effect that saw a new array then would
  // list again without end. The compiler does not cache every array between hooks.
  const instanceIdsKey = instances?.map((instance) => instance.instanceId).join("\n") ?? "";
  const requestKey =
    environmentId === null || instanceIdsKey === ""
      ? null
      : JSON.stringify([environmentId, cwd, instanceIdsKey]);
  const [loaded, setLoaded] = useState<{
    readonly key: string;
    readonly merged: ReturnType<typeof mergeExternalSessionResults>;
  } | null>(null);

  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- lists provider sessions from the server for the request key and drops superseded replies
  useEffect(() => {
    if (requestKey === null || environmentId === null) return;
    let cancelled = false;
    void Promise.all(
      instanceIdsKey.split("\n").map(async (id): Promise<ExternalSessionsInstanceResult> => {
        const providerInstanceId = ProviderInstanceId.make(id);
        const result = await listSessions({
          environmentId,
          input: {
            providerInstanceId,
            ...(cwd === null ? {} : { cwd }),
            limit: IMPORT_SESSION_LIST_LIMIT,
          },
        }).catch(() => null);
        return result?._tag === "Success"
          ? { providerInstanceId, ok: true, ...result.value }
          : { providerInstanceId, ok: false };
      }),
    ).then((results) => {
      if (!cancelled) {
        setLoaded({ key: requestKey, merged: mergeExternalSessionResults(results) });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [cwd, environmentId, instanceIdsKey, listSessions, requestKey]);

  const merged = loaded !== null && loaded.key === requestKey ? loaded.merged : null;
  const notes = useMemo(
    (): ReadonlyArray<string> =>
      merged === null
        ? []
        : [
            ...merged.failedInstanceIds.map((instanceId) =>
              gt("Could not load sessions from {provider}.", {
                provider: providerLabelById.get(instanceId) ?? instanceId,
              }),
            ),
            ...(merged.truncated ? [m(IMPORT_SESSION_TRUNCATED_NOTE)] : []),
          ],
    [gt, m, merged, providerLabelById],
  );
  return { availability, requestKey, merged, notes, providerLabelById };
}
