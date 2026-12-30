import * as Option from "effect/Option";
import { expect, it } from "vite-plus/test";

import { connectMachineAccounts } from "./connectMachineAccounts";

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

it("names nothing while one account is known", () => {
  const accounts = connectMachineAccounts({
    knownAccountIds: ["user_work"],
    profiles,
    accountStates,
  });
  expect(accounts.labelByEnvironmentId.size).toBe(0);
  expect(accounts.failures).toEqual([]);
});
