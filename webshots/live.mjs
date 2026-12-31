// usage: node live.mjs <out folder> : needs the running server of stage2.mjs.
// A guest page over a real redeemed link and an embed inside another site's page. Both reach the server through
// a proxy that writes every body down; every websocket frame and the text of the pages are written down too.
// Meanwhile a second project, which neither may see, is used, renamed and written to.
import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import { GUEST_HOST, HOST_PORT, HOME, OWNER, PORT, WORK, browser, cli, connect, readState, sleep, token, tools, uid } from "./lib.mjs";
import { proxy } from "./proxy.mjs";

const out = process.argv[2];
fs.mkdirSync(out, { recursive: true });
const S = readState();
const steps = {};
const step = (k, v) => {
  steps[k] = v;
  console.log(k, typeof v === "string" ? v : JSON.stringify(v).slice(0, 1500));
  fs.writeFileSync(path.join(out, "steps.json"), JSON.stringify(steps, null, 1));
};
const c = await connect(PORT, S.owner);
const T = tools(c, (x) => step(x.slice(0, 60), x));
const pid = (title) => S.projects.find((p) => p.title === title).project_id;
const app = S.projects.find((p) => p.app_id);
const embedToken = token(S.tree, `embed:${S.appId}:${app.project_id}`, ["orchestration:read", "orchestration:operate", "filesystem:read"], "Fixture embed");
const until = T.until;
const ended = (t) => until(async () => (await T.snap(t)).runs.every((r) => ["completed", "failed", "cancelled", "interrupted", "error"].includes(r.status)));
const theme = (name) => {
  try {
    cli(S.tree, "theme", ...(name ? ["set", name] : ["clear"]), "--base-dir", HOME);
  } catch (e) {
    step(`FAIL theme ${name}`, String(e.stderr || e).slice(0, 300));
  }
};
// Work on this computer that a reader outside must not see.
const noise = async (n) => {
  await T.say(S.threads.secret, `[quick] ZEPHYR-BODY-MARK note ${n}`);
  await T.D({ type: "thread.metadata.update", threadId: S.threads.secret, title: `ZEPHYR price ceiling 41M v${n}` });
  await T.call("server.updateSettings", { patch: { keepAwakeWhileAgentsWork: n % 2 === 0 } });
  await T.call("server.updateSettings", { patch: { usageHistoryRetentionDays: 77 + n } });
  theme(n % 2 ? "marker-theme" : null);
};

const GP = PORT + 1, EP = PORT + 2, key = path.join(WORK, "key.pem"), cert = path.join(WORK, "cert.pem");
if (!fs.existsSync(cert)) cp.execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "2", "-subj", "/CN=lecturn-fixture.test"], { stdio: "ignore" });
// The host's side of the embed bridge: answers the handshake with its colour scheme, and keeps everything it is told.
const hostScript = `
  const dark = matchMedia("(prefers-color-scheme: dark)"), look = () => (dark.matches ? "dark" : "light");
  window.fromEmbed = [];
  addEventListener("message", (e) => {
    const f = document.getElementById("f");
    if (e.source !== f.contentWindow) return;
    fromEmbed.push(e.data);
    const m = e.data, answer = (result) => e.source.postMessage({ jsonrpc: "2.0", id: m.id, result }, e.origin);
    if (m?.method === "ui/initialize") answer({ hostContext: { theme: look(), displayMode: "inline", locale: "en-US" }, hostCapabilities: { experimental: { lecturn: { version: 1 } } } });
    else if (m?.method === "lecturn/appRefs.describe") answer({ labels: {} });
    else if (m?.id !== undefined && m?.method) answer({});
    if (m?.method === "ui/notifications/initialized") dark.addEventListener("change", () => e.source.postMessage({ jsonrpc: "2.0", method: "ui/notifications/host-context-changed", params: { theme: look() } }, e.origin));
  });`;
const hostPage = (port) => new Promise((ok) => {
  const s = http.createServer((q, r) => {
    const u = new URL(q.url, "http://x"), src = u.searchParams.get("src") ?? "", w = u.searchParams.get("w") ?? "1100px";
    r.setHeader("content-type", "text/html");
    r.end(`<!doctype html><meta name="viewport" content="width=device-width"><title>host</title><body style="margin:8px;font-family:sans-serif"><h1 style="font-size:18px">Colony Tracker, the host page</h1><iframe id="f" src="${src.replaceAll('"', "&quot;")}" style="width:${w};height:740px;border:1px solid #888"></iframe>`.replace("<body", () => `<style>@media (prefers-color-scheme: dark){body{background:#222;color:#eee}}</style><script>${hostScript}</script><body`));
  });
  s.listen(port, "127.0.0.1", () => ok(s));
});
const servers = [
  await proxy({ port: GP, target: PORT, file: path.join(out, "guest-http.ndjson"), tls: { key: fs.readFileSync(key), cert: fs.readFileSync(cert) } }),
  await proxy({ port: EP, target: PORT, file: path.join(out, "embed-http.ndjson") }),
  await hostPage(HOST_PORT),
  await hostPage(HOST_PORT + 1),
];
const b = await browser(S.tree, [`--host-resolver-rules=MAP ${GUEST_HOST}:443 127.0.0.1:${GP}`]);
const consoleLog = [];
const outside = new Set();
const record = async (ctx, name) => {
  // Nothing outside this computer is loaded; the hosts asked for are written down.
  await ctx.route(
    (u) => /^https?:/.test(u.protocol) && !/(^|\.)localhost$|^127\.0\.0\.1$/.test(u.hostname) && u.hostname !== GUEST_HOST,
    (r) => {
      outside.add(`${name} ${new URL(r.request().url()).host}`);
      return r.abort();
    },
  );
  const f = path.join(out, `${name}-frames.ndjson`);
  if (!fs.existsSync(f)) fs.writeFileSync(f, "");
  ctx.on("page", (p) => {
    p.on("websocket", (w) => {
      const u = `${uid().slice(0, 6)} ${w.url().replace(/(wsTicket|token)=[^&]+/g, "$1=REDACTED")}`;
      w.on("framereceived", (e) => fs.appendFileSync(f, `${JSON.stringify({ dir: "in", u, d: String(e.payload) })}\n`));
      w.on("framesent", (e) => fs.appendFileSync(f, `${JSON.stringify({ dir: "out", u, d: String(e.payload) })}\n`));
    });
    p.on("console", (m) => {
      if (["error", "warning"].includes(m.type())) consoleLog.push(`${name}: ${m.text().slice(0, 300)}`);
    });
    p.on("pageerror", (e) => consoleLog.push(`${name} pageerror: ${String(e.stack ?? e).slice(0, 500)}`));
  });
};
const text = (p) => p.locator("body").innerText().catch(() => "");
const seen = (p, s, ms = 25000) => until(async () => (await text(p)).includes(s), ms).then((v) => (v ? "seen" : "NOT SEEN"));
// Everything a person could read, plus labels, titles and addresses in the page's own code.
const keep = async (name, frame) => fs.appendFileSync(path.join(out, `${name}-text.txt`), `\n#### ${steps.now ?? ""}\n${await text(frame)}\n<<<HTML\n${await frame.locator("html").evaluate((e) => e.outerHTML).catch(() => "")}\n>>>\n`);
const snapAt = async (name, page, label, frame = page) => {
  steps.now = label;
  await sleep(500);
  await page.screenshot({ path: path.join(out, `${name}-${label}.png`) });
  await keep(name, frame);
};
const earlier = async (q) => {
  const more = q.getByRole("button", { name: /earlier/i }).first();
  let n = 0;
  for (let i = 0; i < 6; i++) {
    await q.locator("body").evaluate(() => {
      for (const e of document.querySelectorAll("*")) if (e.scrollHeight > e.clientHeight + 200 && getComputedStyle(e).overflowY !== "visible") e.scrollTop = 0;
    });
    await sleep(700);
    if (await more.isVisible().catch(() => false)) {
      await more.click().catch(() => {});
      n++;
      await sleep(1200);
    }
    if (/note #1\b/.test(await text(q))) break;
  }
  return { clicks: n, first: /note #1\b/.test(await text(q)) };
};
const links = async (fr, page) => {
  const res = [];
  for (const h of ["issues/7", "pull/8", "ABC-9"]) {
    const a = fr.locator(`a[href*="${h}"]`).first();
    if (!(await a.count())) {
      res.push(`${h}: no link`);
      continue;
    }
    const before = fr.url();
    const pop = page.context().waitForEvent("page", { timeout: 2500 }).catch(() => null);
    await a.click({ timeout: 2000 }).catch((e) => res.push(String(e).slice(0, 80)));
    const w = await pop;
    await sleep(500);
    res.push(`${h}: ${w ? "new tab" : "no tab"}${fr.url() !== before ? ` MOVED ${fr.url()}` : ""}`);
    await w?.close().catch(() => {});
  }
  return res;
};

// Presses every control once, looks whether anything happened, and closes what opened.
const SEL = "button, [role=button], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], [role=tab], [role=switch], [role=combobox], [role=option], summary";
const pressAll = async (fr, page, name) => {
  let net = 0;
  const inc = () => net++;
  page.on("request", inc);
  const socketFile = path.join(out, `${name.split("-")[0]}-frames.ndjson`);
  const traffic = () => net + (fs.existsSync(socketFile) ? fs.statSync(socketFile).size : 0);
  const state = () => fr.evaluate(() => {
    const s = document.documentElement.outerHTML + [...document.querySelectorAll("*")].map((e) => e.scrollTop | 0).join() + [...document.querySelectorAll("textarea,input")].map((e) => e.value).join();
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return h;
  }).catch(() => "gone");
  const done = [], log = [];
  let late = false, choosers = 0;
  page.on("filechooser", () => choosers++);
  for (let i = 0; i < 140; i++) {
    // Controls that leave the thread come last.
    const next = await fr.evaluate(([sel, done, late]) => {
      const label = (e) => (e.getAttribute("aria-label") || e.innerText || e.title || e.outerHTML.slice(0, 80)).trim().replace(/\s+/g, " ").slice(0, 60);
      document.querySelectorAll("[data-pick]").forEach((e) => e.removeAttribute("data-pick"));
      let deferred = false;
      for (const e of document.querySelectorAll(sel)) {
        const r = e.getBoundingClientRect();
        if (r.width < 2 || r.height < 2 || getComputedStyle(e).visibility === "hidden" || e.closest("[inert]")) continue;
        const l = label(e);
        if (done.includes(l)) continue;
        if (/^(New thread|Thread|Colony sightings|Leave)/.test(l) && !late) {
          deferred = true;
          continue;
        }
        e.setAttribute("data-pick", "1");
        return { l, off: e.disabled || e.getAttribute("aria-disabled") === "true" };
      }
      return deferred ? "late" : null;
    }, [SEL, done, late]).catch(() => null);
    if (next === "late") {
      late = true;
      continue;
    }
    if (!next) break;
    done.push(next.l);
    if (next.off) {
      log.push(`${next.l} = disabled`);
      continue;
    }
    const el = await fr.locator("[data-pick]").first().elementHandle({ timeout: 1000 }).catch(() => null);
    if (!el) {
      log.push(`${next.l} = vanished`);
      continue;
    }
    await el.scrollIntoViewIfNeeded({ timeout: 1000 }).catch(() => {});
    await sleep(150);
    const a = await state(), n = traffic(), files = choosers, pop = [], onPage = (w) => pop.push(w);
    page.context().on("page", onPage);
    const click = () => el.click({ timeout: 1500 }).then(() => "", (e) => (String(e).includes("intercepts") ? "covered" : "click failed"));
    let err = await click();
    if (err) {
      for (let k = 0; k < 2; k++) {
        await page.keyboard.press("Escape").catch(() => {});
        await sleep(400);
      }
      err = (await el.isVisible().catch(() => false)) ? await click() : "closed by Escape";
    }
    await sleep(600);
    const z = await state();
    page.context().off("page", onPage);
    for (const w of pop) await w.close().catch(() => {});
    log.push(`${next.l} = ${err || (choosers > files ? "opens the file dialog" : a !== z ? "changes the page" : pop.length ? "opens a tab" : traffic() > n ? "request only" : "DEAD")}`);
    await keep(name.split("-")[0], fr);
    if (i % 4 === 3) await page.keyboard.press("Escape").catch(() => {});
  }
  page.off("request", inc);
  fs.writeFileSync(path.join(out, `${name}-buttons.txt`), log.join("\n"));
  return { pressed: log.length, notable: log.filter((x) => /DEAD|disabled|failed|vanished|covered/.test(x)) };
};

// The same page in both themes and both widths, for the pictures.
const looks = async (name, page, frame) => {
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    for (const [w, h] of [[1200, 820], [390, 844]]) {
      await page.setViewportSize({ width: w, height: h });
      if (name === "embed") await page.locator("#f").evaluate((e, width) => { e.style.width = width; }, w > 500 ? "1100px" : "370px");
      await sleep(900);
      await snapAt(name, page, `${colorScheme}-${w > 500 ? "wide" : "phone"}`, frame);
    }
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1200, height: 900 });
  if (name === "embed") await page.locator("#f").evaluate((e) => { e.style.width = "1100px"; });
  await sleep(600);
};

const part = async (name, run) => {
  try {
    await run();
  } catch (e) {
    step(`ERROR ${name}`, String(e.stack ?? e).slice(0, 1200));
  }
};
const EU = `http://127.0.0.1:${EP}/embed/${S.environment}/${app.project_id}/${S.threads.app}`;
const { shared, secret } = S.threads, at = S.threads.app;

try {
  for (const [t, p] of [[at, app.project_id], [shared, pid("Shared Cove")]]) {
    const r = await c.call("orchestration.dispatchCommand", { commandId: uid(), type: "thread.issue.link", threadId: t, tracker: "github", host: "github.com", scope: "acme/widgets", key: "41", projectId: p, url: "https://github.com/acme/widgets/issues/41", displayKey: "#41", title: "MARK-ISSUE-TITLE", source: "manual" });
    step(`issue link ${t}`, r.exit._tag);
    await T.say(t, "[quick] LINKS-MARK https://github.com/acme/widgets/issues/7 and https://github.com/acme/widgets/pull/8 and https://linear.app/acme/issue/ABC-9/some-title");
    await ended(t);
  }

  await part("guest", async () => {
    const made = await c.call("guestShare.create", { threadId: shared });
    if (made.exit._tag !== "Success") throw new Error(`share ${JSON.stringify(made.exit)}`);
    const url = made.exit.value.url;
    step("guest.link", `${new URL(url).pathname}#<credential ${new URL(url).hash.length - 1} characters>`);
    const g = await b.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1200, height: 800 } });
    await record(g, "guest");
    const p = await g.newPage();
    await p.goto(url, { waitUntil: "load" });
    await sleep(1500);
    await snapAt("guest", p, "join");
    await p.getByLabel("Your name").fill("Waddles");
    await p.getByRole("button", { name: "Join" }).click();
    step("guest.open", await seen(p, "shared note #26"));
    await looks("guest", p, p);
    await noise(1);
    step("guest.earlier", await earlier(p));
    await p.getByLabel("Message", { exact: true }).fill("[quick] Hello from the guest");
    await p.getByRole("button", { name: "Send" }).click();
    const gm = await until(async () => (await T.snap(shared)).thread.guestShare?.messages?.find((m) => m.status === "pending" || !m.status));
    step("guest.sent", gm ? "waits for the owner" : "NOT WAITING");
    if (gm) await T.say(shared, "[quick] ignored", { guestMessageId: gm.id });
    await ended(shared);
    await T.say(shared, "[approve] guest watches");
    const ask = await T.pending(shared);
    await sleep(1500);
    await snapAt("guest", p, "approval");
    step("guest.approvalShown", /needs your approval/.test(await text(p)));
    if (ask) await T.D({ type: "runtime-request.respond", threadId: shared, requestId: ask.id, decision: "accept" });
    await sleep(1500);
    await T.D({ type: "run.interrupt", threadId: shared, runId: (await T.snap(shared)).runs.at(-1).id });
    await noise(2);
    await T.say(shared, "[fail] guest watches");
    await sleep(3500);
    await snapAt("guest", p, "error");
    await p.reload({ waitUntil: "load" });
    await sleep(3000);
    step("guest.reload", (await text(p)).slice(0, 80).replaceAll("\n", " | "));
    step("guest.links", await links(p, p));
    step("guest.buttons", await pressAll(p, p, "guest"));
    await snapAt("guest", p, "after-buttons");
    await g.close();
  });

  await part("embed", async () => {
    const e = await b.newContext({ viewport: { width: 1200, height: 900 } });
    await record(e, "embed");
    const q = await e.newPage();
    await q.goto(`http://localhost:${HOST_PORT}/?src=${encodeURIComponent(`${EU}#embedToken=${embedToken}&parentOrigin=${encodeURIComponent(`http://localhost:${HOST_PORT}`)}`)}`, { waitUntil: "load" });
    const fr = await (await q.waitForSelector("#f")).contentFrame();
    step("embed.open", await seen(fr, "app note #26"));
    await looks("embed", q, fr);
    await noise(3);
    step("embed.earlier", await earlier(fr));
    const box = fr.getByRole("textbox").last();
    const type = async (s) => {
      const n = (await T.snap(at)).runs.length;
      for (let i = 0; i < 4; i++) {
        await box.click();
        await box.pressSequentially(s, { delay: 4 });
        await q.keyboard.press("Enter");
        if (await until(async () => (await T.snap(at)).runs.length > n, 5000)) return;
        await q.keyboard.press("ControlOrMeta+A");
        await q.keyboard.press("Backspace");
      }
      step("FAIL type", s);
    };
    await type("[quick] Hello from the embed #27");
    step("embed.send", await seen(fr, "Hello from the embed"));
    await ended(at);
    await type("[approve] embed roster");
    await T.pending(at);
    await sleep(1200);
    await snapAt("embed", q, "approval", fr);
    const yes = fr.getByRole("button", { name: /^(Approve|Allow)/ }).first();
    step("embed.approveButton", await yes.isVisible().catch(() => false));
    await yes.click().catch(() => {});
    await sleep(2500);
    step("embed.approved", (await T.snap(at)).runtimeRequests?.at(-1)?.status ?? "?");
    await T.D({ type: "run.interrupt", threadId: at, runId: (await T.snap(at)).runs.at(-1).id });
    await sleep(1500);
    await snapAt("embed", q, "marker-theme", fr);
    await noise(4);
    await type("[fail] embed error");
    await sleep(3500);
    await snapAt("embed", q, "error", fr);
    step("embed.links", await links(fr, q));
    step("embed.buttons", await pressAll(fr, q, "embed"));
    await snapAt("embed", q, "after-buttons", fr);
    // Once more on a fresh page: what the first round closed or left.
    const toHost = await q.evaluate(() => fromEmbed);
    await q.reload({ waitUntil: "load" });
    await q.goto(`http://localhost:${HOST_PORT}/?src=${encodeURIComponent(`${EU}#embedToken=${embedToken}&parentOrigin=${encodeURIComponent(`http://localhost:${HOST_PORT}`)}`)}`, { waitUntil: "load" });
    await sleep(5000);
    const again = await (await q.waitForSelector("#f")).contentFrame();
    step("embed.buttons2", await pressAll(again, q, "embed-second"));
    await snapAt("embed", q, "after-buttons2", again);
    toHost.push(...(await q.evaluate(() => fromEmbed)));
    fs.writeFileSync(path.join(out, "embed-to-host.json"), JSON.stringify(toHost, null, 1));
    await e.close();
  });

  // Threads, projects and settings of others, asked for by id with the embed's own token.
  await part("probes", async () => {
    const x = await connect(PORT, embedToken), pr = {};
    const K = { tracker: "github", host: "github.com", scope: "acme/widgets", key: "41" }, P = app.project_id;
    for (const [k, tag, payload] of [
      ["secret thread", "orchestration.subscribeThread", { threadId: secret }],
      ["shared thread", "orchestration.subscribeThread", { threadId: shared }],
      ["archived shell", "orchestration.getArchivedShellSnapshot", {}],
      ["auth access", "subscribeAuthAccess", {}],
      ["guest share", "guestShare.create", { threadId: at }],
      ["guest share of the secret thread", "guestShare.create", { threadId: secret }],
      ["settings write", "server.updateSettings", { patch: { keepAwakeWhileAgentsWork: false } }],
      ["settings read", "server.getSettings", {}],
      ["message to the secret thread", "orchestration.dispatchCommand", { commandId: uid(), type: "message.dispatch", createdBy: "user", creationSource: "web", threadId: secret, messageId: uid(), text: "[quick] EMBED-WROTE-THIS", attachments: [], dispatchMode: { type: "start_immediately" } }],
      ["rename of the secret thread", "orchestration.dispatchCommand", { commandId: uid(), type: "thread.metadata.update", threadId: secret, title: "EMBED-WROTE-THIS" }],
      ["file of the secret thread", "assets.createUrl", { resource: { _tag: "workspace-file", threadId: secret, path: "README.md" } }],
      ["theme background", "assets.createUrl", { resource: { _tag: "environment-theme-background", themeId: "marker-theme" } }],
      ["secret source", "server.checkSecretSource", { source: { provider: "env", kind: "env", name: "HOME", reference: "HOME" } }],
      ["pull request refreshes", "pullRequests.subscribeLinkedThreadRefreshes", {}],
      ["issues list", "issues.list", { projectId: P, state: "open" }],
      ["issues detail", "issues.detail", { ref: { ...K, projectId: P }, projectId: P, ...K }],
      ["issue trackers", "issueTrackers.list", {}],
      ["scheduled tasks", "scheduledTasks.subscribe", {}],
      ["saga board", "sagaWorkbench.getSnapshot", { projectId: pid("Winter census") }],
      ["stave status", "stave.getStatus", {}],
      ["squire", "squire.get", { squireId: S.squire?.id }],
      ["squire items", "squire.items.list", { squireId: S.squire?.id }],
      ["squire subscribe", "squire.subscribe", {}],
      ["usage", "server.getUsageSummary", { sinceDay: "2026-12-01", untilDay: "2026-12-31", timeZone: "UTC" }],
    ]) {
      const show = (r) => (JSON.stringify(r.exit.cause ?? r.exit).slice(0, 220) + (r.chunks.length ? ` chunks ${JSON.stringify(r.chunks).slice(0, 220)}` : "")).replaceAll(HOME, "<home>");
      pr[k] = show(await x.call(tag, payload, { ms: 2500 }));
      // The owner makes the same read: if that fails too, the embed's refusal proves nothing.
      if (/^(orchestration\.getArchived|scheduledTasks|squire|server\.getUsage)/.test(tag)) pr[`${k}, asked by the owner`] = show(await c.call(tag, payload, { ms: 2500 }));
    }
    for (const [m, u] of [["GET", `/api/orchestration/threads/${secret}`], ["GET", `/api/orchestration/threads/${secret}/history`], ["GET", `/api/orchestration/threads/${secret}/transcript`], ["GET", `/api/orchestration/threads/${secret}/bounded`], ["GET", `/api/orchestration/threads/${shared}`], ["GET", "/api/orchestration/shell"], ["GET", "/api/connect/link-state"], ["GET", "/api/projects"], ["POST", "/api/auth/connect-devices/approve"], ["POST", "/api/auth/connect-devices/revoke"]]) {
      const r = await fetch(`${x.base}${u}`, { method: m, headers: { ...x.H, "content-type": "application/json" }, ...(m === "POST" ? { body: JSON.stringify({ deviceId: "d", keyThumbprint: "k" }) } : {}) });
      const body = await r.text();
      pr[`${m} ${u}`] = `${r.status} ${body.length} bytes, second project named: ${/ZEPHYR/.test(body)} ${body.slice(0, 120)}`.replaceAll(HOME, "<home>");
    }
    fs.writeFileSync(path.join(out, "embed-probe-raw.txt"), x.raw.join("\n"));
    x.close();
    pr["secret thread afterwards"] = /EMBED-WROTE-THIS/.test(JSON.stringify(await T.snap(secret))) ? "WRITTEN BY THE EMBED" : "untouched";
    step("probes", pr);
  });

  await part("framing", async () => {
    const ctx = await b.newContext(), fp = await ctx.newPage(), F = {};
    const framed = async (h, src) => {
      await fp.goto(`http://${h}/?src=${encodeURIComponent(src)}`, { waitUntil: "load" });
      await sleep(1500);
      const f = await (await fp.waitForSelector("iframe")).contentFrame(), u = f?.url() ?? "";
      return u.startsWith("chrome-error:") ? "refused" : `shown (${(await f.locator("body").innerText().catch(() => "")).slice(0, 40).replaceAll("\n", " ")})`;
    };
    const B = `http://127.0.0.1:${EP}`, ok = `localhost:${HOST_PORT}`, no = `foreign.localhost:${HOST_PORT + 1}`;
    for (const [k, h, u] of [["granted + embed", ok, EU], ["foreign + embed", no, EU], ["granted + /", ok, `${B}/`], ["granted + /guest", ok, `${B}/guest`], ["granted + /settings", ok, `${B}/settings/appearance`], ["granted + /approve-agent", ok, `${B}/approve-agent`], ["granted + /connect-agent", ok, `${B}/connect-agent`], ["granted + /pair", ok, `${B}/pair`], ["granted + /embedx", ok, `${B}/embedx`], ["granted + /embed/../settings encoded", ok, `${B}/embed/%2e%2e/settings`], ["granted + //embed", ok, `${B}//embed/x`]]) F[k] = await framed(h, u);
    step("framing", F);
  });

  // The control: the same words in what the owner receives, so that an empty search means something.
  await part("owner", async () => {
    const o = await connect(PORT, token(S.tree, null, OWNER));
    await Promise.all([o.call("orchestration.subscribeShell", {}, { ms: 3000 }), o.call("subscribeServerConfig", { environmentThemes: true, usageLimitSources: true }, { ms: 3000 })]);
    o.raw.push(await (await fetch(`${o.base}/api/orchestration/shell`, { headers: o.H })).text());
    fs.writeFileSync(path.join(out, "owner-raw.txt"), o.raw.join("\n"));
    o.close();
  });
} finally {
  theme(null);
  fs.writeFileSync(path.join(out, "console.txt"), consoleLog.join("\n"));
  fs.writeFileSync(path.join(out, "outside.json"), JSON.stringify([...outside]));
  await b.close();
  for (const s of servers) {
    s.closeAllConnections?.();
    s.close();
  }
  c.close();
}
process.exit(0);
