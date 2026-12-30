import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ProviderInstanceId } from "@lecturn/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import type { ProviderTextGeneration } from "@lecturn/provider-core/server/textGeneration";
import { AcpRegistrySettings } from "../settings.ts";
import * as AcpRegistrySupport from "./AcpRegistrySupport.ts";
import { makeAcpRegistryTextGeneration } from "./textGeneration.ts";

const instanceId = ProviderInstanceId.make("acpRegistry_test");
const decodeSettings = Schema.decodeEffect(AcpRegistrySettings);

describe("makeAcpRegistryTextGeneration", () => {
  it.effect("refuses workflow summaries without starting the agent", () => {
    const resolved: Array<string> = [];
    return Effect.gen(function* () {
      const textGeneration: ProviderTextGeneration = yield* makeAcpRegistryTextGeneration({
        instanceId,
        settings: yield* decodeSettings({ agentId: "test-agent" }),
        environment: {},
      });
      const error = yield* Effect.flip(
        textGeneration.generateWorkflowSummary({
          cwd: process.cwd(),
          message: "Fix the parser.",
          modelSelection: { instanceId, model: "default" },
        }),
      );
      expect(error.operation).toBe("generateWorkflowSummary");
      expect(error.detail).toContain("cannot summarize workflows");
      expect(resolved).toEqual([]);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.mock(AcpRegistrySupport.AcpRegistryCatalog)({
            resolve: (agentId) => {
              resolved.push(String(agentId));
              return Effect.die("the agent must not start");
            },
          }),
        ),
      ),
    );
  });
});
