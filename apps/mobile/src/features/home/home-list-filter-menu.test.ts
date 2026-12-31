import { EnvironmentId } from "@lecturn/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import type { WorkspaceEnvironment } from "../../state/workspaceModel";
import {
  buildEnvironmentFilterActions,
  buildHomeListFilterMenuItems,
  homeListFilterEnvironments,
} from "./home-list-filter-menu";

it("groups matching environment names under their owning account and keeps attention visible", () => {
  const accounts = ["user_a", "user_b"].map((accountId) => ({
    accountId,
    email: `${accountId}@example.test`,
    label: accountId,
    preset: "jade",
    signedIn: true,
  }));
  const onEnvironmentChange = vi.fn();
  const menu = buildHomeListFilterMenuItems({
    environments: [
      { environmentId: EnvironmentId.make("a"), label: "Laptop" },
      { environmentId: EnvironmentId.make("b"), label: "Laptop" },
    ],
    projects: [],
    selectedEnvironmentId: null,
    selectedProjectKey: null,
    onEnvironmentChange,
    onProjectChange: vi.fn(),
    accountSections: {
      accounts,
      owners: new Map([
        ["a", "user_a"],
        ["b", "user_b"],
      ]),
    },
    accountAttention: new Map([["user_a", "1 awaiting approval"]]),
  });
  const environments = menu[0];
  if (!environments || !("items" in environments)) throw new Error("Expected environments");
  const a = environments.items[1],
    b = environments.items[2];
  expect(a?.title).toContain("1 awaiting approval");
  const owned = b && "items" in b ? b.items[0] : undefined;
  if (!owned || "items" in owned) throw new Error("Expected owned environment action");
  owned.onPress();
  expect(onEnvironmentChange).toHaveBeenCalledWith("b");
});

describe("buildEnvironmentFilterActions", () => {
  const environments = [
    { environmentId: EnvironmentId.make("a"), label: "Laptop" },
    { environmentId: EnvironmentId.make("b"), label: "Laptop" },
    { environmentId: EnvironmentId.make("c"), label: "Desk" },
  ];

  it("lists environments flat without account sections, like upstream", () => {
    expect(
      buildEnvironmentFilterActions({
        environments,
        selectedEnvironmentId: EnvironmentId.make("b"),
      }),
    ).toEqual([
      { id: "all", title: "All environments", state: "off" },
      { id: '"a"', title: "Laptop", state: "off" },
      { id: '"b"', title: "Laptop", state: "on" },
      { id: '"c"', title: "Desk", state: "off" },
    ]);
  });

  it("groups environments per account with sign-in and attention labels", () => {
    const accounts = ["user_a", "user_b"].map((accountId) => ({
      accountId,
      email: `${accountId}@example.test`,
      label: accountId,
      preset: "jade",
      signedIn: accountId === "user_a",
    }));
    expect(
      buildEnvironmentFilterActions({
        environments,
        selectedEnvironmentId: null,
        accountSections: {
          accounts,
          owners: new Map([
            ["a", "user_a"],
            ["b", "user_b"],
          ]),
        },
        accountAttention: new Map([["user_a", "1 awaiting approval"]]),
      }),
    ).toEqual([
      { id: "all", title: "All environments", state: "on" },
      {
        id: "account:user_a",
        title: "user_a · 1 awaiting approval",
        subactions: [{ id: '"a"', title: "Laptop", state: "off" }],
      },
      {
        id: "account:user_b",
        title: "user_b · Sign in again",
        subactions: [{ id: '"b"', title: "Laptop", state: "off" }],
      },
      {
        id: "account:direct",
        title: "Direct connections",
        subactions: [{ id: '"c"', title: "Desk", state: "off" }],
      },
    ]);
  });
});

function environment(
  environmentId: string,
  environmentLabel: string,
  isEnabled: boolean,
): WorkspaceEnvironment {
  return {
    environmentId: EnvironmentId.make(environmentId),
    environmentLabel,
    displayUrl: "",
    isRelayManaged: false,
    isEnabled,
    connectionState: isEnabled ? "connected" : "available",
    connectionError: null,
    connectionErrorTraceId: null,
  };
}

it("offers only switched-on environments, sorted by label", () => {
  expect(
    homeListFilterEnvironments([
      environment("env-studio", "Studio", true),
      environment("env-laptop", "Laptop", false),
      environment("env-desk", "Desk", true),
    ]),
  ).toEqual([
    { environmentId: "env-desk", label: "Desk", connectionState: "connected" },
    { environmentId: "env-studio", label: "Studio", connectionState: "connected" },
  ]);
});
