import * as Option from "effect/Option";
import { mFallback } from "gt-react";
import { expect, it } from "vite-plus/test";

import { connectFailuresText, connectMachineAccounts } from "./connectMachineAccounts";

const failure = new Error("Sign in again.");
const accountStates = new Map([
  ["user_home", { environments: new Map([["studio", {}]]), error: Option.none() }],
  [
    "user_work",
    {
      environments: new Map([
        ["studio", {}],
        ["build-box", {}],
      ]),
      error: Option.some(failure),
    },
  ],
]) as unknown as Parameters<typeof connectMachineAccounts>[0]["accountStates"];
const profiles = new Map([
  ["user_home", { email: "sam@home.test" }],
  ["user_work", { email: "sam@work.test", label: "Work" }],
]);

it("names the account of each machine and of each failed listing", () => {
  const accounts = connectMachineAccounts({
    knownAccountIds: ["user_home", "user_work"],
    profiles,
    accountStates,
  });
  expect(Object.fromEntries(accounts.labelByEnvironmentId)).toEqual({
    studio: "home.test",
    "build-box": "Work",
  });
  expect(accounts.failures).toEqual([{ label: "Work", error: failure }]);
});

it("keeps the failure of an account whose profile is not cached", () => {
  const { failures, labelByEnvironmentId } = connectMachineAccounts({
    knownAccountIds: ["user_home", "user_work"],
    profiles: new Map([["user_home", { email: "sam@home.test" }]]),
    accountStates,
  });
  expect(failures).toEqual([{ label: undefined, error: failure }]);
  expect([...labelByEnvironmentId.keys()]).toEqual(["studio"]);
});

it("says which account failed and why, without the part that is not known", () => {
  const text = (...failures: Parameters<typeof connectFailuresText>[0]) =>
    connectFailuresText(failures, mFallback);
  expect(text()).toBeNull();
  expect(text({ label: "Work", error: failure })).toBe("Work: Sign in again.");
  expect(text({ label: undefined, error: failure })).toBe("Sign in again.");
  expect(text({ label: "Work", error: new Error("") })).toBe("Work: An error occurred.");
  expect(
    text({ label: "Work", error: failure }, { label: "home.test", error: new Error("Offline.") }),
  ).toBe("Work: Sign in again. · home.test: Offline.");
});

it("names nothing while one account is known", () => {
  const accounts = connectMachineAccounts({
    knownAccountIds: ["user_work"],
    profiles,
    accountStates,
  });
  expect(accounts.labelByEnvironmentId.size).toBe(0);
  expect(accounts.failures).toEqual([]);
});
