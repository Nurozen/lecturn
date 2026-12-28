import "../../index.css";

import { RegistryProvider } from "@effect/atom-react";
import { EnvironmentId } from "@lecturn/contracts";
import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";

import {
  accountByEnvironmentIdAtom,
  connectAccountProfilesAtom,
} from "../../cloud/connectAccounts";
import { knownConnectAccountsAtom } from "../../cloud/knownAccounts";
import { ConnectDeviceApprovalSettings } from "./ConnectDeviceApprovalSettings";

const environmentId = EnvironmentId.make("environment-1");

const renderRequest = (accountIds: ReadonlyArray<string>, owner: string | null) =>
  render(
    <RegistryProvider
      initialValues={[
        [knownConnectAccountsAtom, { accountIds, needsSignIn: [], synced: true }],
        [
          connectAccountProfilesAtom,
          new Map([
            ["work", { email: "ada@work.example" }],
            ["home", { email: "ada@home.example" }],
          ]),
        ],
        [accountByEnvironmentIdAtom, new Map(owner === null ? [] : [[environmentId, owner]])],
      ]}
    >
      <ConnectDeviceApprovalSettings
        environmentId={environmentId}
        requests={[
          {
            id: "request-1",
            scopes: [],
            subject: "connect",
            createdAt: "2026-01-01T00:00:00.000Z",
            expiresAt: "2026-01-01T00:10:00.000Z",
            connectDeviceRequest: {
              verificationCode: "ABCD-1234",
              client: { deviceType: "mobile", label: "Ada's phone" },
            },
          },
        ]}
        devices={[]}
        canWrite
        requestRevoke={() => {}}
      />
    </RegistryProvider>,
  );

it("names the owning account on a request once several accounts are known", async () => {
  await using screen = await renderRequest(["work", "home"], "work");
  await expect
    .element(screen.getByText(/^Ada's phone/))
    .toHaveTextContent(
      "Ada's phone, signed in as ada@work.example. Approve only if the device in front of you shows this code.",
    );
});

it.each([
  { name: "one account is known", accountIds: ["work"], owner: "work" },
  { name: "the host's owner is unknown", accountIds: ["work", "home"], owner: null },
])("names no account when $name", async ({ accountIds, owner }) => {
  await using screen = await renderRequest(accountIds, owner);
  await expect
    .element(screen.getByText(/^Ada's phone/))
    .toHaveTextContent("Ada's phone. Approve only if the device in front of you shows this code.");
});
