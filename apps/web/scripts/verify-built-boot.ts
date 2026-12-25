// @effect-diagnostics nodeBuiltinImport:off - plain Node script CI runs against the built client.
// Boots the built web client in headless Chromium and fails if it reaches showBootError.
// Source-level browser tests never run the production chunk graph, where boot breaks hide.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { chromium } from "playwright";

import { hostedAgentApprovalEnabled } from "../vite/hostedAgentApproval.ts";

const distDir = NodeURL.fileURLToPath(new URL("../dist/", import.meta.url));
const origin = "http://lecturn-boot.test";
// With no server, the client retries its session for about 15s before it renders.
const timeoutMs = 60_000;

if (!NodeFS.existsSync(NodePath.join(distDir, "index.html"))) {
  console.error(`No web build at ${distDir}. Run the web build first.`);
  process.exit(1);
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });

  // Serve dist with an SPA fallback; the client has no server here, so other requests fail fast.
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    const file = NodePath.join(distDir, decodeURIComponent(url.pathname));
    const isAsset =
      file.startsWith(distDir) && NodeFS.statSync(file, { throwIfNoEntry: false })?.isFile();
    if (isAsset) return route.fulfill({ path: file });
    if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/.well-known/")) {
      return route.fulfill({ status: 503 });
    }
    return route.fulfill({ path: NodePath.join(distDir, "index.html") });
  });

  await page.goto(`${origin}/`);
  // React replaces the static #boot-shell splash when it mounts; showBootError fills it instead.
  const settled = await page.waitForSelector("#root > :not(#boot-shell), #boot-error-reload", {
    timeout: timeoutMs,
  });

  if (await settled.evaluate((node) => node.id === "boot-error-reload")) {
    console.error("The built web client failed to boot:");
    for (const error of errors) console.error(error);
    process.exitCode = 1;
  } else {
    console.log("The built web client booted and mounted React.");
  }

  // Environments offer "Approve with Lecturn Connect" only while the web app serves this file.
  const marker = await page.evaluate(async () => {
    const response = await fetch("/.well-known/lecturn-agent-approval.json");
    if (!response.ok) return null;
    return { type: response.headers.get("content-type"), body: await response.text() };
  });
  const enabled = hostedAgentApprovalEnabled(process.env.LECTURN_HOSTED_AGENT_APPROVAL);
  const markerIsRight = enabled
    ? marker?.body === '{"approvalPath":"/approve-agent"}' &&
      marker.type?.startsWith("application/json") === true
    : marker === null;
  if (!markerIsRight) {
    console.error(`Wrong agent approval marker (enabled: ${enabled}): ${JSON.stringify(marker)}`);
    process.exitCode = 1;
  }
} finally {
  await browser.close();
}
