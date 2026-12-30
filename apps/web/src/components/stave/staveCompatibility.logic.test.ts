import type { StaveStatus } from "@lecturn/contracts";
import { ProjectId } from "@lecturn/contracts";
import { describe, expect, it } from "vite-plus/test";
import { m } from "../../i18n/messages";
import {
  staveMemoryConfigurationText,
  staveOperationUnavailableReason,
  staveProviderSupportText,
} from "./staveCompatibility.logic";

const status: StaveStatus = {
  runnable: { path: "/bin/stave", source: "settings", version: "0.4.0", commit: null },
  runnableError: null,
  configPath: "/config.yaml",
  configExists: true,
  roots: null,
  marmot: { available: true, version: null },
  lastFailure: null,
  pendingCleanups: [],
  features: {
    source: "help",
    commands: [],
    unsupportedOperations: ["createSaga", "lifecycleAction", "destroySpace"],
  },
};

describe("Stave compatibility", () => {
  it("preserves actions for an older server and gates only reported unsupported operations", () => {
    expect(staveOperationUnavailableReason(undefined, "createSaga", m)).toBeNull();
    const { features, ...olderStatus } = status;
    expect(features).toBeDefined();
    expect(staveOperationUnavailableReason(olderStatus, "createSaga", m)).toBeNull();
    expect(staveOperationUnavailableReason(status, "createSpace", m)).toBeNull();
    expect(staveOperationUnavailableReason(status, "createSaga", m)).toContain(
      "Create saga is unavailable",
    );
  });
  it("always permits metadata recovery while gating disk cleanup", () => {
    const operation = {
      kind: "lifecycleAction",
      projectId: ProjectId.make("project"),
      workspaceRoot: "/space",
      force: false,
      memory: "keep",
    } as const;
    expect(staveOperationUnavailableReason(status, { ...operation, action: "keep" }, m)).toBeNull();
    expect(
      staveOperationUnavailableReason(status, { ...operation, action: "dismiss" }, m),
    ).toBeNull();
    expect(
      staveOperationUnavailableReason(
        status,
        { ...operation, action: "retry", target: "destroy" },
        m,
        false,
      ),
    ).not.toBeNull();
  });
  it("uses the actual saga kind for lifecycle compatibility and leaves unknown roots to preview", () => {
    const operation = {
      kind: "lifecycleAction",
      projectId: ProjectId.make("project"),
      workspaceRoot: "/space",
      force: false,
      memory: "keep",
      action: "archiveNow",
    } as const;
    const sagaMissing = {
      ...status,
      features: { source: "help", commands: [], unsupportedOperations: ["sagaArchive"] },
    } as const;
    expect(staveOperationUnavailableReason(sagaMissing, operation, m, true)).toContain(
      "Archive saga",
    );
    expect(staveOperationUnavailableReason(sagaMissing, operation, m, false)).toBeNull();
    expect(staveOperationUnavailableReason(sagaMissing, operation, m)).toBeNull();
    const spaceMissing = {
      ...status,
      features: { ...sagaMissing.features, unsupportedOperations: ["archiveSpace"] },
    };
    expect(staveOperationUnavailableReason(spaceMissing, operation, m, true)).toBeNull();
    expect(staveOperationUnavailableReason(spaceMissing, operation, m, false)).toContain(
      "Archive space",
    );
  });
  it("distinguishes project configuration from adapter support and connection proof", () => {
    expect(staveMemoryConfigurationText({ state: "configured" }, m)).toContain(
      "has not been verified",
    );
    expect(
      staveMemoryConfigurationText({ state: "unavailable", code: "missing_config" }, m),
    ).toContain("missing");
    expect(
      staveMemoryConfigurationText({ state: "unavailable", code: "future_code" }, m),
    ).toContain("could not be loaded");
    expect(staveMemoryConfigurationText({}, m)).toContain("has not reported");
    expect(
      staveProviderSupportText({ supported: true, limitation: "external_server_unsupported" }, m),
    ).toBe("Local servers only");
    expect(staveProviderSupportText({ supported: false }, m)).toBe("Unavailable");
  });
});
