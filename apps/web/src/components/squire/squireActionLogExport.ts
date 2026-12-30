import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { EnvironmentSupervisor } from "@lecturn/client-runtime/connection";
import {
  environmentDownloadFailure,
  openConnectedEnvironmentDownload,
} from "@lecturn/client-runtime/state/environmentHttpAuth";
import { createEnvironmentCommand } from "@lecturn/client-runtime/state/runtime";
import type { SquireId } from "@lecturn/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { FetchHttpClient } from "effect/http";

import { connectionAtomRuntime } from "../../connection/runtime";
import { squireActionLogPath } from "./squireActionLogExport.logic";

class SquireActionLogExportError extends Schema.TaggedError<SquireActionLogExportError>()(
  "SquireActionLogExportError",
  { message: Schema.String },
) {}

const fail = (message: string) => new SquireActionLogExportError({ message });

/**
 * Fetches the read-scoped NDJSON export with the environment's own credentials. A plain
 * link carries only a same-origin cookie, so a remote, bearer, or relayed (DPoP) environment
 * would refuse it; this signs the request and renews an expired credential.
 */
export const squireActionLogExport = createEnvironmentCommand(connectionAtomRuntime, {
  label: "squire:action-log-export",
  execute: Effect.fn("squireActionLogExport.execute")(function* ({
    squireId,
  }: {
    readonly squireId: SquireId;
  }) {
    const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
    if (Option.isNone(yield* SubscriptionRef.get(supervisor.prepared))) {
      return yield* fail(m(msg("Reconnect this environment to export the action log.")));
    }
    const body = yield* openConnectedEnvironmentDownload({
      path: squireActionLogPath(squireId),
      timeoutMs: 60_000,
    }).pipe(
      Effect.mapError((error) =>
        fail(
          {
            "not-found": m(msg("This Squire's action log was not found.")),
            refused: m(msg("The action log could not be exported with this connection.")),
            unreachable: m(msg("Could not reach the environment to export the action log.")),
          }[environmentDownloadFailure(error)],
        ),
      ),
      Effect.flatMap((response) =>
        response.arrayBuffer.pipe(
          Effect.mapError(() =>
            fail(m(msg("Could not reach the environment to export the action log."))),
          ),
        ),
      ),
      Effect.provide(FetchHttpClient.layer),
    );
    return new Blob([body], { type: "application/x-ndjson" });
  }, Effect.timeout("60 seconds")),
});
