import {
  connectionRoutes,
  EnvironmentRegistry,
  removedWithRelay,
} from "@lecturn/client-runtime/connection";
import { createRuntimeCommand } from "@lecturn/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { msg } from "gt-react-native";

import { MobileDatabase } from "../../persistence/mobile-database";
import { connectionAtomRuntime } from "../../connection/runtime";
import { m } from "../../i18n/messages";
import { archiveCloudComposerDrafts } from "../../state/use-composer-drafts";

export class CloudDraftArchiveError extends Schema.TaggedError<CloudDraftArchiveError>()(
  "CloudDraftArchiveError",
  {
    environmentCount: Schema.Number,
    hasAccountId: Schema.Boolean,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return m(
      msg(
        "{count, plural, other {Could not preserve local drafts for {count} cloud environments before sign-out.}}",
        { count: this.environmentCount },
      ),
    );
  }
}

export const removeCloudEnvironments = createRuntimeCommand(connectionAtomRuntime, {
  label: "cloud:preserve-drafts-and-remove-environments",
  execute: Effect.fn("removeCloudEnvironments")(function* (accountId: string | null) {
    if (accountId === null) return;
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    const entries = yield* SubscriptionRef.get(registry.entries);
    const environmentIds = new Set(
      [...entries.values()]
        .filter(
          (entry) =>
            connectionRoutes(entry).some(
              (route) =>
                route.target._tag === "RelayConnectionTarget" &&
                route.target.accountId === accountId,
            ) && removedWithRelay(entry),
        )
        .map((entry) => entry.target.environmentId),
    );
    // Backup failure must retain local file owners so a later sign-in can retry.
    yield* Effect.tryPromise({
      // Resolve draft owners against every environment, not just the removed ones.
      try: () =>
        archiveCloudComposerDrafts(
          accountId,
          environmentIds,
          [...entries.values()].map((entry) => entry.target.environmentId),
        ),
      catch: (cause) =>
        new CloudDraftArchiveError({
          environmentCount: environmentIds.size,
          hasAccountId: accountId !== null,
          cause,
        }),
    });
    const database = yield* MobileDatabase;
    for (const environmentId of environmentIds)
      yield* database.clearEnvironmentCache(environmentId);
    yield* registry.removeRelayEnvironments({ accountId });
  }),
});
