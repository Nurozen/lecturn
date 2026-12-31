import { useAtomValue } from "@effect/atom-react";
import {
  AuthRelayReadScope,
  type EnvironmentCloudLinkStateResult,
  type EnvironmentId,
} from "@lecturn/contracts";
import { thrownErrorMessage } from "@lecturn/client-runtime/errors";
import * as Cause from "effect/Cause";
import { useGT, useMessages } from "gt-react";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentCatalog } from "../connection/catalog";
import { isEmbedLocation } from "../embed/embedAuth";
import { usePrimaryEnvironmentId } from "../state/environments";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readEnvironmentScope, useEnvironmentScope } from "../state/session";
import type { CloudLinkTarget } from "./linkEnvironment";
import { connectedGenerationSignal } from "./primaryCloudLinkRefresh";
import { hasCloudPublicConfig } from "./publicConfig";

// Loaded on demand so the /embed startup graph never contains cloud linking
// (scripts/check-embed-chunks.ts).
const readCloudLinkState = (target: CloudLinkTarget) =>
  Effect.promise(() => import("./linkEnvironment")).pipe(
    Effect.flatMap((linkEnvironment) => linkEnvironment.readCloudLinkState({ target })),
  );

const cloudLinkStateAtom = Atom.family((environmentId: EnvironmentId) => {
  const connectedGeneration = connectedGenerationSignal(
    Atom.make((get) =>
      Option.getOrUndefined(AsyncResult.value(get(environmentCatalog.stateAtom(environmentId)))),
    ),
  );
  return connectionAtomRuntime.atom(readCloudLinkState({ environmentId })).pipe(
    Atom.swr({
      staleTime: 5_000,
      revalidateOnMount: true,
      revalidateOnFocus: true,
      focusSignal: typeof window === "undefined" ? undefined : Atom.windowFocusSignal,
    }),
    Atom.makeRefreshOnSignal(connectedGeneration),
    Atom.setIdleTTL(5 * 60_000),
    Atom.withLabel(`cloud-link:${environmentId}`),
  );
});

const EMPTY_CLOUD_LINK_STATE_ATOM = Atom.make(
  AsyncResult.success<EnvironmentCloudLinkStateResult | null>(null),
).pipe(Atom.keepAlive, Atom.withLabel("cloud-link:null"));

/** The local host's publisher is authoritative even when another account is active. */
export const primaryCloudPublisherAtom = Atom.make((get) => {
  // The embed's credential cannot read Connect state, and its host's account is the user's tab's.
  if (isEmbedLocation()) return null;
  for (const [environmentId, entry] of get(environmentCatalog.catalogValueAtom).entries) {
    if (entry.target._tag !== "PrimaryConnectionTarget") continue;
    const state = Option.getOrNull(AsyncResult.value(get(cloudLinkStateAtom(environmentId))));
    return state?.linked && state.cloudUserId && !state.deviceRelayConflict
      ? { environmentId, accountId: state.cloudUserId }
      : null;
  }
  return null;
}).pipe(Atom.withLabel("primary-cloud-publisher"));

function refreshCloudLinkState(target: CloudLinkTarget | null): void {
  if (target && readEnvironmentScope(target.environmentId, AuthRelayReadScope)) {
    appAtomRegistry.refresh(cloudLinkStateAtom(target.environmentId));
  }
}

export function readCachedCloudLinkState(target: CloudLinkTarget) {
  if (!readEnvironmentScope(target.environmentId, AuthRelayReadScope)) return null;
  const result = appAtomRegistry.get(cloudLinkStateAtom(target.environmentId));
  return result._tag === "Success" ? result.value : null;
}

export function useCloudLinkState(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const resolve = useMessages();
  const canReadRelay = useEnvironmentScope(environmentId, AuthRelayReadScope);
  const target: CloudLinkTarget | null = environmentId === null ? null : { environmentId };
  // Builds without Lecturn Connect have no link to read; skip the request.
  const atom =
    environmentId !== null && hasCloudPublicConfig() && canReadRelay
      ? cloudLinkStateAtom(environmentId)
      : EMPTY_CLOUD_LINK_STATE_ATOM;
  const result = useAtomValue(atom);
  const refresh = () => {
    refreshCloudLinkState(target);
  };
  let error: string | null = null;
  if (result._tag === "Failure") {
    const cause = Cause.squash(result.cause);
    error =
      (cause instanceof Error ? thrownErrorMessage(cause, resolve) : null) ??
      gt("Could not read Lecturn Connect link state.");
  }

  return {
    data: result._tag === "Failure" ? null : AsyncResult.getOrElse(result, () => null),
    error,
    isPending: result.waiting,
    refresh,
    target,
  };
}

export function usePrimaryCloudLinkState() {
  return useCloudLinkState(usePrimaryEnvironmentId());
}
