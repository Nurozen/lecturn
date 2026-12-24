// @effect-diagnostics nodeBuiltinImport:off - builds to a temporary folder and loads Vercel's own router.
import * as NodeFSP from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { build } from "vite-plus";
import { describe, expect, it } from "vite-plus/test";

import { routeTree } from "../../routeTree.gen";
import { config as vercelConfig } from "../../../vercel";
import {
  hostedAgentApprovalEnabled,
  hostedAgentApprovalPlugin,
} from "../../../vite/hostedAgentApproval";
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

const MARKER_PATH = "/.well-known/lecturn-agent-approval.json";

/** The marker in the output of a small build with the app's own `public/`, or null without one. */
async function builtMarker(enabled: boolean): Promise<string | null> {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "lecturn-marker-"));
  try {
    const entry = NodePath.join(directory, "entry.js");
    await NodeFSP.writeFile(entry, "console.log(1);\n");
    const outDir = NodePath.join(directory, "dist");
    await build({
      configFile: false,
      root: directory,
      publicDir: NodeURL.fileURLToPath(new URL("../../../public", import.meta.url)),
      logLevel: "silent",
      plugins: [hostedAgentApprovalPlugin(enabled)],
      build: { outDir, rolldownOptions: { input: entry } },
    });
    // The folder's other files prove that `public/` was copied.
    const files = await NodeFSP.readdir(NodePath.join(outDir, ".well-known"));
    expect(files).toContain("apple-app-site-association.json");
    return files.includes(NodePath.basename(MARKER_PATH))
      ? await NodeFSP.readFile(NodePath.join(outDir, MARKER_PATH), "utf8")
      : null;
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
}

interface VercelRoute {
  readonly src?: string;
  readonly dest?: string;
  readonly handle?: string;
  readonly continue?: boolean;
}

// @vercel/config depends on the package Vercel's CLI uses to turn a config into its route table.
const { getTransformedRoutes } = NodeModule.createRequire(
  NodeModule.createRequire(import.meta.url).resolve("@vercel/config/v1"),
)("@vercel/routing-utils") as {
  readonly getTransformedRoutes: (config: unknown) => {
    readonly routes: ReadonlyArray<VercelRoute>;
    readonly error: unknown;
  };
};

/** The file Vercel serves for `path` when the deployment holds `files`, or "404". */
function vercelAnswer(path: string, files: ReadonlyArray<string>): string {
  const { routes, error } = getTransformedRoutes(vercelConfig);
  expect(error).toBeNull();
  for (const route of routes) {
    if (route.handle === "filesystem" && files.includes(path)) return path;
    if (route.src === undefined || route.continue === true) continue;
    if (new RegExp(route.src).test(path)) return route.dest ?? "redirect";
  }
  return "404";
}

describe("hosted agent approval", () => {
  it.each([
    [undefined, false],
    ["", false],
    ["0", false],
    ["false", false],
    ["yes", false],
    ["1", true],
    [" TRUE ", true],
  ])("reads LECTURN_HOSTED_AGENT_APPROVAL=%j as %s", (value, enabled) => {
    expect(hostedAgentApprovalEnabled(value)).toBe(enabled);
  });

  // The server lets the hosted page approve only while it can read this file from the hosted app.
  it("publishes the marker only in a build with approval on", async () => {
    expect(await builtMarker(false)).toBeNull();
    const marker = await builtMarker(true);
    expect(JSON.parse(marker ?? "")).toEqual({ approvalPath: "/approve-agent" });
    const paths = Object.values(routeTree.children ?? {}).map(
      (route: { readonly options: { readonly path?: string } }) => route.options.path,
    );
    expect(paths).toContain("/approve-agent");
  });

  it("answers 404 for a missing marker on Vercel, and changes no other path", () => {
    expect(vercelAnswer(MARKER_PATH, [])).toBe("404");
    expect(vercelAnswer(MARKER_PATH, [MARKER_PATH])).toBe(MARKER_PATH);
    for (const path of [
      "/",
      "/approve-agent",
      "/connect-agent",
      "/threads/env-1/thread-1",
      "/.well-known/other.json",
      "/.well-known/lecturn-agent-approval",
      "/x/.well-known/lecturn-agent-approval.json",
    ]) {
      expect(vercelAnswer(path, []), path).toBe("/index.html");
    }
    const appleFile = "/.well-known/apple-app-site-association.json";
    expect(vercelAnswer("/.well-known/apple-app-site-association", [appleFile])).toBe(appleFile);
    expect(vercelAnswer("/privacy-policy", ["/privacy-policy/index.html"])).toBe(
      "/privacy-policy/index.html",
    );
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
