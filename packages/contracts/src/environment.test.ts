import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { ExecutionEnvironmentDescriptor } from "./environment.ts";

const decodeDescriptor = Schema.decodeUnknownSync(ExecutionEnvironmentDescriptor);

const descriptor = {
  environmentId: "environment-1",
  label: "Local",
  platform: { os: "darwin", arch: "arm64" },
  serverVersion: "0.0.32",
  capabilities: { repositoryIdentity: true },
} as const;

describe("ExecutionEnvironmentDescriptor", () => {
  it("decodes old, recognized and future manual installation descriptors", () => {
    expect(decodeDescriptor(descriptor).capabilities.serverInstallation).toBeUndefined();
    for (const installation of [
      { kind: "npx" },
      { kind: "npm-global", prefix: "/opt/node" },
      { kind: "lecturn-launcher", launcher: "/opt/bin/lecturn", baseDir: "/data/lecturn" },
    ]) {
      expect(
        decodeDescriptor({
          ...descriptor,
          capabilities: { ...descriptor.capabilities, serverInstallation: installation },
        }).capabilities.serverInstallation,
      ).toEqual(installation);
    }
    const spaced = {
      kind: "lecturn-launcher",
      launcher: "/opt/bin/lecturn ",
      baseDir: " /data/lecturn ",
    };
    expect(
      decodeDescriptor({
        ...descriptor,
        capabilities: { ...descriptor.capabilities, serverInstallation: spaced },
      }).capabilities.serverInstallation,
    ).toEqual(spaced);
    for (const installation of [
      { kind: "future-manager" },
      { kind: "npm-global" },
      { kind: "lecturn-launcher", launcher: "lecturn" },
    ]) {
      expect(
        decodeDescriptor({
          ...descriptor,
          capabilities: { ...descriptor.capabilities, serverInstallation: installation },
        }).capabilities.serverInstallation,
      ).toBeUndefined();
    }
  });

  it("treats a missing thread forking capability as unsupported under version skew", () => {
    expect(decodeDescriptor(descriptor).capabilities.threadForking).toBeUndefined();
  });

  it("preserves an advertised thread forking capability", () => {
    expect(
      decodeDescriptor({
        ...descriptor,
        capabilities: { ...descriptor.capabilities, threadForking: true },
      }).capabilities.threadForking,
    ).toBe(true);
  });
});

describe("ExecutionEnvironmentDescriptor stave capability", () => {
  it("treats a missing stave capability as unsupported under version skew", () => {
    expect(decodeDescriptor(descriptor).capabilities.stave).toBeUndefined();
  });

  it("preserves the advertised Stave protocol version", () => {
    expect(
      decodeDescriptor({
        ...descriptor,
        capabilities: { ...descriptor.capabilities, stave: { protocolVersion: 1 } },
      }).capabilities.stave,
    ).toEqual({ protocolVersion: 1 });
  });
});
