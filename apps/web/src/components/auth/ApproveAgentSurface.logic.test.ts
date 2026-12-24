// @effect-diagnostics nodeBuiltinImport:off - reads the static file the hosted app serves.
import * as NodeFS from "node:fs";

import { describe, expect, it } from "vite-plus/test";

import { routeTree } from "../../routeTree.gen";
import { config as vercelConfig } from "../../../vercel";
import { approveAgentStep, codePageLink } from "./ApproveAgentSurface.logic";
import { hostedApprovalRefusal } from "./ConnectAgentSurface.logic";

const one = {
  isLoaded: true,
  isSignedIn: true,
  sessionReady: true,
  knownAccountIds: ["user_a"],
  needsSignIn: [],
  knownAccountsSynced: true,
  ownerAccountId: null,
  picked: null,
};
const several = { ...one, knownAccountIds: ["user_a", "user_b"] };

describe("hosted agent approval", () => {
  // The server offers the hosted page only when it can read this file from the hosted app.
  it("publishes a marker that names the approval route", () => {
    const marker: unknown = JSON.parse(
      NodeFS.readFileSync(
        new URL("../../../public/.well-known/lecturn-agent-approval.json", import.meta.url),
        "utf8",
      ),
    );
    expect(marker).toEqual({ approvalPath: "/approve-agent" });
    const paths = Object.values(routeTree.children ?? {}).map(
      (route: { readonly options: { readonly path?: string } }) => route.options.path,
    );
    expect(paths).toContain("/approve-agent");
  });

  it("refuses frames for the approval route only, and still serves the app there", () => {
    const framed = (vercelConfig.routes ?? []).filter((route) =>
      JSON.stringify(route).includes("frame-ancestors"),
    );
    expect(framed).toEqual([
      {
        src: "/approve-agent/?",
        headers: {
          "Content-Security-Policy": "frame-ancestors 'none'",
          "X-Frame-Options": "DENY",
        },
        continue: true,
      },
    ]);
  });

  it("uses the only account, or the one that owns the environment, and otherwise asks", () => {
    expect(approveAgentStep(one)).toEqual({ _tag: "consent", accountId: "user_a" });
    expect(approveAgentStep(several)).toEqual({ _tag: "choose" });
    expect(approveAgentStep({ ...several, ownerAccountId: "user_b" })).toEqual({
      _tag: "consent",
      accountId: "user_b",
    });
    expect(approveAgentStep({ ...several, picked: { accountId: "user_a" } })).toEqual({
      _tag: "consent",
      accountId: "user_a",
    });
  });

  it("asks again after Use another account, and never uses an account that needs sign-in", () => {
    const owned = { ...several, ownerAccountId: "user_b" };
    expect(approveAgentStep({ ...owned, picked: "ask" })).toEqual({ _tag: "choose" });
    expect(approveAgentStep({ ...owned, needsSignIn: ["user_b"] })).toEqual({ _tag: "choose" });
    expect(approveAgentStep({ ...several, picked: { accountId: "user_gone" } })).toEqual({
      _tag: "choose",
    });
  });

  it("waits for the account to load and asks a signed-out visitor to sign in", () => {
    expect(approveAgentStep({ ...one, isLoaded: false })).toEqual({ _tag: "wait" });
    expect(approveAgentStep({ ...one, sessionReady: false })).toEqual({ _tag: "wait" });
    expect(approveAgentStep({ ...one, knownAccountsSynced: false })).toEqual({ _tag: "wait" });
    expect(approveAgentStep({ ...one, isSignedIn: false })).toEqual({ _tag: "sign-in" });
  });

  it("keeps the request on the code page link and drops the hosted app's own parameter", () => {
    expect(codePageLink("https://box.example.net/", "?client_id=c1&environment=env-1")).toBe(
      "https://box.example.net/connect-agent?client_id=c1",
    );
  });

  it("says when a level needs a code, and allows full access for an app on this computer", () => {
    const remote = {
      clientName: "Agent",
      redirectHost: "agent.example",
      environmentHost: "box.example.net",
      csrfToken: "csrf",
      oneClickAccess: ["read-only", "auto"] as const,
    };
    expect(hostedApprovalRefusal(remote, null)).toBeNull();
    expect(hostedApprovalRefusal(remote, "auto")).toBeNull();
    expect(hostedApprovalRefusal(remote, "full-access")).toContain("needs a sign-in code");
    expect(hostedApprovalRefusal(remote, "approval-required")).toContain("cannot give");
    expect(
      hostedApprovalRefusal(
        { ...remote, redirectHost: "localhost:5123", oneClickAccess: ["full-access"] },
        "full-access",
      ),
    ).toBeNull();
    const { csrfToken: _omitted, ...noAccess } = remote;
    expect(hostedApprovalRefusal(noAccess, null)).toContain("cannot approve agents");
  });
});
