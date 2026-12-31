// usage: node shots.mjs <out folder> <lang> <light|dark> <wide|phone> [scene names, comma separated]
// Walks the running server's app. Writes one picture per scene, facts.json, errors.json and outside.json.
import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { PORT, HOME, browser, cli, connect, readState, tools, uid } from "./lib.mjs";

const [out, lang, theme, size, onlyArg] = process.argv.slice(2);
const S = readState();
const E = S.environment;
const only = onlyArg ? onlyArg.split(",") : null;
const wide = size === "wide";
const VP = wide ? { width: 1440, height: 900 } : { width: 390, height: 844 };
const base = `http://127.0.0.1:${PORT}`;
fs.mkdirSync(out, { recursive: true });

const errors = [];
const outside = new Set();
const facts = {};
let current = "start";
const save = (name, value) => fs.writeFileSync(path.join(out, name), JSON.stringify(value, null, 1));

const b = await browser(S.tree);
const ctx = await b.newContext({
  viewport: VP,
  colorScheme: theme,
  locale: "en-US",
  timezoneId: "UTC",
  ...(wide ? {} : { isMobile: true, hasTouch: true }),
});
// Nothing outside this computer is loaded; the hosts asked for are written down.
await ctx.route(
  (u) => !["127.0.0.1", "localhost"].includes(u.hostname) && /^https?:/.test(u.protocol),
  (r) => {
    outside.add(new URL(r.request().url()).host);
    return r.abort();
  },
);
// The language is a client setting. The hook counts React commits in a production build.
await ctx.addInitScript((language) => {
  try {
    const k = "lecturn:client-settings:v1";
    if (!sessionStorage.getItem("fixture-language")) {
      sessionStorage.setItem("fixture-language", "1");
      localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k) ?? "{}"), language }));
    }
  } catch {}
  let n = 0;
  window.__commits = () => n;
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ ??= {
    renderers: new Map(),
    supportsFiber: true,
    inject: () => 1,
    onScheduleFiberRoot() {},
    onCommitFiberRoot() { n++; },
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
    checkDCE() {},
  };
}, lang);

const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
await cdp.send("Performance.enable");
page.setDefaultTimeout(8000);
page.on("pageerror", (e) => errors.push({ scene: current, level: "pageerror", text: String(e.stack ?? e).slice(0, 700) }));
page.on("console", (m) => {
  if (!["error", "warning"].includes(m.type())) return;
  errors.push({ scene: current, level: m.type(), text: m.text().slice(0, 400), at: (m.location().url ?? "").replace(/^https?:\/\/[^/]+/, "").slice(0, 120) });
});

// A label in English or in the page's language, so the same steps work in every round.
const dir = path.join(S.tree, "apps/web/src/i18n/translations");
const EN = JSON.parse(fs.readFileSync(path.join(dir, "en.json"), "utf8"));
const TR = lang === "en" ? {} : JSON.parse(fs.readFileSync(path.join(dir, `${lang}.json`), "utf8"));
const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const tr = (s, start = false, vars = {}) => {
  const names = new Set([s]);
  for (const [k, v] of Object.entries(EN)) if (v === s && typeof TR[k] === "string") names.add(TR[k]);
  const filled = [...names].map((n) => n.replace(/\{(\w+)\}/g, (all, k) => vars[k] ?? all));
  return new RegExp(`^\\s*(${filled.map(esc).join("|")})${start ? "" : "\\s*$"}`);
};

const wait = (ms = 700) => page.waitForTimeout(ms);
const vis = (l) => l.filter({ visible: true }).first();
const btn = (s, start, vars) => vis(page.getByRole("button", { name: tr(s, start, vars) }));
const has = (l) => l.count().then((n) => n > 0, () => false);
// A press that finds nothing is a fact of the scene, not the end of the run.
const press = async (l, missing, options) => {
  const ok = await l.click({ timeout: 4000, ...options }).then(() => true, () => false);
  if (!ok) (facts[`${current}-missing`] ??= []).push(missing);
  return ok;
};
const go = async (p, ms = 1800) => {
  await page.evaluate((q) => {
    history.pushState({}, "", q);
    dispatchEvent(new PopStateEvent("popstate"));
  }, p);
  await wait(ms);
};

const read = () => page.evaluate(() => {
  const seen = (e) => {
    const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    return r.width > 1 && r.height > 1 && s.visibility !== "hidden" && s.opacity !== "0" && e.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  };
  const texts = new Set(), labels = new Set(), cut = [], wrapped = [], beyond = [];
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (w.nextNode()) {
    const p = w.currentNode.parentElement, s = w.currentNode.data.trim();
    if (!s || !p || p.closest("script,style") || !seen(p)) continue;
    texts.add(s);
    const c = getComputedStyle(p);
    if (/hidden|clip/.test(c.overflowX) && p.scrollWidth > p.clientWidth + 1) cut.push([s.slice(0, 90), p.clientWidth, p.scrollWidth]);
    else if (/hidden|clip/.test(c.overflowY) && p.scrollHeight > p.clientHeight + 3) cut.push([s.slice(0, 90), "height", p.clientHeight, p.scrollHeight]);
  }
  // Short controls and headings whose text takes more than one line.
  for (const e of document.querySelectorAll("button, [role=tab], [role=menuitem], [data-slot=badge], h1, h2, h3")) {
    const t = e.innerText?.trim();
    if (!t || t.length > 60 || t.includes("\n") || !seen(e)) continue;
    const r = document.createRange();
    r.selectNodeContents(e);
    const lh = parseFloat(getComputedStyle(e).lineHeight) || 20, h = r.getBoundingClientRect().height;
    if (h > lh * 1.9) wrapped.push([t.slice(0, 70), Math.round(h), Math.round(lh)]);
  }
  for (const e of document.querySelectorAll("[aria-label],[title],[placeholder],[data-placeholder]")) {
    if (!seen(e)) continue;
    for (const a of ["aria-label", "title", "placeholder", "data-placeholder"]) if (e.getAttribute(a)?.trim()) labels.add(e.getAttribute(a).trim());
  }
  // Things that stick out of the window on the right with nothing that scrolls or clips them.
  for (const e of document.querySelectorAll("body *")) {
    const r = e.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.right <= innerWidth + 2 || r.left >= innerWidth || e.closest("svg") || !seen(e)) continue;
    let p = e.parentElement;
    while (p && getComputedStyle(p).overflowX === "visible") p = p.parentElement;
    if (!p) beyond.push((e.innerText || e.tagName).trim().slice(0, 50));
  }
  return {
    url: location.pathname + location.search,
    lang: document.documentElement.lang,
    dark: document.documentElement.classList.contains("dark"),
    docScroll: [document.documentElement.scrollWidth, innerWidth],
    texts: [...texts],
    labels: [...labels],
    cut: cut.slice(0, 60),
    wrapped: wrapped.slice(0, 40),
    beyond: beyond.slice(0, 20),
    headings: [...document.querySelectorAll("h1,h2,h3,h4")].filter(seen).map((e) => `${e.tagName} ${e.innerText.trim().slice(0, 60)} ${getComputedStyle(e).fontSize}/${getComputedStyle(e).fontWeight}`),
  };
});

const shot = async (name, extra = {}) => {
  if (wide && !extra.hover) await page.mouse.move(1438, 898);
  await wait(250);
  const f = await read().catch((e) => ({ failed: String(e).slice(0, 200) }));
  const all = [...(f.texts ?? []), ...(f.labels ?? [])];
  const crash = all.filter((x) => /something went wrong|too many re-renders|minified react|unexpected application error/i.test(x));
  const t3 = all.filter((x) => /\bT3\b|t3\.(chat|codes)/i.test(x) && !/^MIT License\s+Copyright/.test(x));
  facts[name] = { ...f, ...extra, crash, t3 };
  await page.screenshot({ path: path.join(out, `${name}.png`) });
  console.log(name, f.url ?? f.failed, f.texts?.length ?? 0, crash.length ? `CRASH ${crash[0]}` : "", t3.length ? `NAME ${t3[0].slice(0, 160)}` : "");
  save("facts.json", facts);
};

// The whole of a page that scrolls inside, in one picture. The settings dialog has a greatest height, which is
// lifted for the picture.
const tall = async (name, extra) => {
  const hidden = await page.evaluate(() => {
    let most = 0;
    for (const e of document.querySelectorAll("main, main *, [data-slot=sidebar-inset] *, [role=dialog] *"))
      if (/auto|scroll/.test(getComputedStyle(e).overflowY) && e.clientHeight > innerHeight / 2) most = Math.max(most, e.scrollHeight - e.clientHeight);
    return most;
  });
  if (hidden > 4) {
    const height = await page.evaluate(([hidden, max]) => {
      const dialog = [...document.querySelectorAll("[role=dialog]")].at(-1), r = dialog?.getBoundingClientRect();
      const want = Math.min(max, Math.round(innerHeight + hidden + 4));
      if (r && r.height > innerHeight / 2 && r.height < innerHeight - 8) {
        dialog.setAttribute("data-tall", dialog.getAttribute("style") ?? "");
        dialog.style.maxHeight = "none";
        if (innerWidth > 700 && r.width > 900) dialog.style.height = `${want - 80}px`;
      }
      return want;
    }, [hidden, 5200]);
    await page.setViewportSize({ width: VP.width, height });
    await wait(700);
  }
  await shot(name, { ...extra, hidden });
  if (hidden > 4) {
    await page.evaluate(() => {
      for (const e of document.querySelectorAll("[data-tall]")) {
        e.setAttribute("style", e.getAttribute("data-tall"));
        e.removeAttribute("data-tall");
      }
    });
    await page.setViewportSize(VP);
    await wait(250);
  }
};

// How busy a page is that nobody touches: React commits, script time and layouts in four seconds.
const measure = async () => {
  const { metrics } = await cdp.send("Performance.getMetrics");
  const o = Object.fromEntries(metrics.map((x) => [x.name, x.value]));
  return { commits: await page.evaluate(() => window.__commits()), taskMs: o.TaskDuration * 1000, scriptMs: o.ScriptDuration * 1000, layouts: o.LayoutCount, styles: o.RecalcStyleCount };
};
const idle = async () => {
  await wait(1500);
  const a = await measure();
  await wait(4000);
  const z = await measure();
  return { idle4s: Object.fromEntries(Object.keys(a).map((k) => [k, Math.round(z[k] - a[k])])) };
};

const closeAll = async (n = 2) => {
  for (let i = 0; i < n; i++) {
    await page.keyboard.press("Escape");
    await wait(250);
  }
};
const thread = (id, ms = 2200) => go(`/${E}/${id}`, ms);
const toTop = async () => {
  await page.evaluate(() => {
    for (const e of document.querySelectorAll("main *"))
      if (/auto|scroll/.test(getComputedStyle(e).overflowY) && e.clientHeight > innerHeight / 3 && e.scrollHeight > e.clientHeight + 20) e.scrollTop = 0;
  });
  await wait(700);
};
// Opens the folded work groups and tool rows of the timeline.
const unfold = async () => {
  for (let k = 0; k < 2; k++) {
    for (const g of await page.locator('main [aria-expanded="false"]').all()) {
      const skip = await g.evaluate((e) => !!e.closest("form,header,aside,[data-sidebar],[role=toolbar],[data-slot=composer-shell]") || !!e.getAttribute("aria-haspopup")).catch(() => true);
      if (!skip && (await g.isVisible().catch(() => false))) await g.click({ timeout: 700 }).catch(() => {});
    }
    await wait(700);
  }
};
const openSidebar = async () => {
  if (wide) return;
  await press(btn("Toggle main sidebar"), "Toggle main sidebar");
  await wait(900);
};
const closeSidebar = async () => {
  if (!wide) await closeAll(1);
};
// Right click on a thread's row in the sidebar, by its place: the parts of a row differ between the two sides.
const rowMenu = async (title) => {
  for (const l of await page.getByText(title, { exact: true }).all()) {
    await l.scrollIntoViewIfNeeded({ timeout: 1000 }).catch(() => {});
    const r = await l.boundingBox().catch(() => null);
    if (!r || r.x > 256 || r.width < 5) continue;
    await page.mouse.click(r.x + Math.min(20, r.width / 2), r.y + r.height / 2, { button: "right" });
    await wait(800);
    if (await has(page.locator("[role=menu]"))) return true;
  }
  (facts[`${current}-missing`] ??= []).push(`menu of ${title}`);
  return false;
};
const project = (t) => S.projects.find((p) => p.title === t).project_id;
const T = S.threads, V = S.live;

const scenes = {
  async home() {
    await go("/", 2500);
    await shot("home", await idle());
  },
  async sidebar() {
    await thread(T.report);
    await openSidebar();
    await shot("sidebar");
    if (wide) {
      // Buttons that only show under the pointer.
      for (const l of await page.getByText("Count the penguins on every ridge", { exact: true }).all()) {
        const r = await l.boundingBox().catch(() => null);
        if (!r || r.x > 256 || r.width < 5) continue;
        await page.mouse.move(r.x + 20, r.y + r.height / 2);
        await wait(700);
        await shot("sidebar-row-hover", { hover: true });
        break;
      }
      await rowMenu("Count the penguins on every ridge");
      await shot("sidebar-row-menu");
      await closeAll(1);
    }
    await closeSidebar();
  },
  async draft() {
    await thread(T.report);
    await openSidebar();
    await press(btn("New thread in {project}", false, { project: "Penguin Lab" }), "New thread in Penguin Lab");
    await wait(2500);
    if (!page.url().includes("/draft/")) {
      await closeSidebar();
      facts["draft-missing"] = ["no draft opened"];
    }
    const background = await page.evaluate(() => [...document.querySelectorAll("main canvas, main img, main *")].filter((e) => {
      const r = e.getBoundingClientRect();
      return r.width > innerWidth * 0.4 && r.height > 200 && (/CANVAS|IMG/.test(e.tagName) || getComputedStyle(e).backgroundImage !== "none");
    }).map((e) => `${e.tagName} ${getComputedStyle(e).backgroundImage.slice(0, 80)}`).slice(0, 6));
    await shot("draft", { ...(await idle()), background });
    await press(vis(page.getByRole("button", { name: /gpt-6-astra/i })), "model picker");
    await wait(900);
    await shot("model-picker");
    await closeAll();
  },
  async thread() {
    await thread(T.report);
    await shot("thread-bottom", await idle());
    await toTop();
    await shot("thread-top");
    await unfold();
    await toTop();
    await shot("thread-rows");
    await tall("thread-tall");
    await thread(T.rows);
    await unfold();
    await tall("thread-subagents");
    await thread(T.code);
    await shot("thread-code");
  },
  async details() {
    await thread(T.report);
    await press(btn("Toggle thread details panel"), "Toggle thread details panel");
    await wait(900);
    await shot("thread-details");
    await press(btn("Toggle thread details panel"), "Toggle thread details panel, again");
    await closeAll(1);
  },
  async changes() {
    await thread(T.report);
    await press(btn("Toggle right panel"), "Toggle right panel");
    await wait(1200);
    await shot("right-panel");
    // The menu's entry ends with its key "D"; a tool row's "Open diff" starts with the same word in German and Japanese.
    await press(vis(page.getByRole("button", { name: new RegExp(`${tr("Diff", true).source}\\s*D?\\s*$`) })), "Diff");
    await wait(2500);
    await shot("changed-files", await idle());
    if (await press(btn("Expand all files"), "Expand all files")) {
      await wait(1800);
      await shot("changed-files-open");
      await press(btn("Collapse all files"), "Collapse all files");
      await wait(600);
    }
    if (await press(vis(page.getByText("src/census.ts", { exact: true })), "src/census.ts")) {
      await wait(1500);
      await shot("file-view");
    }
    await press(btn("Toggle right panel"), "Toggle right panel, again");
    await closeAll(1);
  },
  async approval() {
    await thread(V.approval);
    await shot("approval", await idle());
  },
  async question() {
    await thread(V.question);
    await shot("question");
  },
  async queue() {
    await thread(V.queue);
    await shot("queue");
    await thread(V.held);
    await shot("queue-held");
  },
  async steer() {
    await thread(V.steer);
    await unfold();
    await shot("steer-notice");
    await thread(V.steered);
    await unfold();
    await shot("steer-read");
  },
  async states() {
    for (const k of ["failed", "limit", "plan", "mcpapp", "secret-card"]) {
      await thread(V[k]);
      await shot(`thread-${k}`);
    }
    await thread(V.working);
    await shot("thread-working", await idle());
  },
  async palette() {
    await thread(T.report);
    await page.keyboard.press("ControlOrMeta+k");
    await wait(900);
    // Without the palette the words below would go into the message box.
    if (!(await has(page.locator("[role=dialog]")))) throw new Error("no command palette");
    await shot("palette");
    await page.keyboard.type("Add project");
    await wait(900);
    await page.keyboard.press("Enter");
    await wait(1200);
    await shot("add-project");
    if (await press(vis(page.getByText(tr("New Stave space"))), "New Stave space")) {
      await wait(1800);
      await shot("stave-new-space");
    }
    await closeAll(4);
  },
  async apps() {
    await thread(T.app, 2500);
    await shot("app-thread");
    await go(`/apps/${S.appId}`, 2500);
    await openSidebar();
    await shot("app-page");
    await press(vis(page.getByRole("radio", { name: tr("Projects") }).or(page.getByRole("tab", { name: tr("Projects") })).or(page.getByRole("button", { name: tr("Projects") }))), "Projects switch");
    await wait(600);
    await closeSidebar();
  },
  async squire() {
    if (!S.squire) throw new Error("the seed made no Squire");
    await go(`/squires/${E}/${S.squire.id}`, 4000);
    await shot("squire-home", await idle());
  },
  async stave() {
    await go(`/sagas/${E}/${project("Winter census")}`, 4000);
    await shot("stave-board", await idle());
    await tall("stave-board-tall");
    await thread(T.api, 2500);
    await shot("stave-thread");
  },
  async usage() {
    await go("/usage", 4000);
    await tall("usage", await idle());
  },
  async lists() {
    for (const [name, p] of [["pull-requests", "/pull-requests"], ["issues", "/issues"], ["workflows", "/workflows"], ["decisions", `/decisions/${E}/${project("Shared Cove")}`]]) {
      await go(p, 2800);
      await shot(name);
    }
  },
  async settings() {
    const routes = fs.readdirSync(path.join(S.tree, "apps/web/src/routes"));
    const pages = routes.map((f) => /^_chat\.settings\.([\w-]+)\.tsx$/.exec(f)?.[1]).filter((s) => s && s !== "open-source-licenses");
    for (const s of pages) {
      await go(`/settings/${s}`, s === "diagnostics" ? 3500 : 1700);
      if (s === "general") await shot("settings-as-shown");
      await tall(`settings-${s}`, ["scheduled-tasks", "appearance", "connections"].includes(s) ? await idle() : {});
    }
  },
  async webhook() {
    await go("/settings/scheduled-tasks", 2500);
    await press(vis(page.getByText("New sighting")), "webhook task row");
    await wait(1200);
    await shot("task-open");
    await press(btn("Actions for {title}", false, { title: "New sighting" }), "Actions for New sighting");
    await wait(700);
    await shot("task-menu");
    if (await press(vis(page.getByRole("menuitem", { name: tr("Edit", true) })), "Edit")) {
      await wait(1500);
      await tall("task-edit");
    }
    await closeAll(3);
  },
  async pages() {
    await go("/welcome", 3000);
    await shot("welcome");
    await go("/connect-agent", 1500);
    await shot("connect-agent");
    await page.goto(base);
    await wait(3000);
  },
  // The worktree stays. Leaving the second question deletes the thread, so every round brings its own.
  async "delete"() {
    if (!wide) return;
    const c = await connect(PORT, S.owner), t = `fixture-worktree-${uid().slice(0, 8)}`;
    await tools(c).D({ type: "thread.delete", threadId: T.worktree });
    await tools(c).create(t, project("Penguin Lab"), "Count the west shelf", { branch: "count-west-shelf", worktreePath: S.worktree });
    c.close();
    await wait(1500);
    await thread(t, 3000);
    await rowMenu("Count the west shelf");
    await press(vis(page.locator("[role=menu]").locator("button, [role=menuitem]").filter({ hasText: tr("Delete", true) })), "Delete in the menu");
    await wait(1200);
    await shot("delete-1");
    const text = await page.locator("[role=alertdialog], [role=dialog]").last().innerText().catch(() => "");
    facts["delete-1"].question = text;
    if (await has(page.locator("[role=alertdialog], [role=dialog]"))) {
      await press(page.locator("[role=alertdialog], [role=dialog]").last().getByRole("button").last(), "confirm of the first question");
      await wait(1500);
      await shot("delete-2", { question: await page.locator("[role=alertdialog], [role=dialog]").last().innerText().catch(() => "") });
    }
    await closeAll(3);
  },
  // Last, because the rows change once this browser knows a second computer.
  async computers() {
    const own = { ...process.env, SHOTS_WORK: path.join(process.env.SHOTS_WORK, `second-${path.basename(out)}-${uid().slice(0, 6)}`), SHOTS_PORT: String(PORT + 20) };
    const run = (...a) => cp.execFileSync(process.execPath, [path.join(import.meta.dirname, a[0]), ...a.slice(1)], { env: own, encoding: "utf8", timeout: 240000 });
    fs.mkdirSync(own.SHOTS_WORK, { recursive: true });
    try {
      const { label, link } = JSON.parse(run("second.mjs", S.tree).trim().split("\n").at(-1));
      await go("/settings/connections", 2500);
      await press(btn("Add environment"), "Add environment");
      await wait(900);
      await page.getByPlaceholder("backend.example.com").fill(link);
      await wait(400);
      await press(page.locator("[role=dialog]").last().getByRole("button", { name: tr("Add environment") }).last(), "Add environment in the dialog");
      await wait(6000);
      await shot("computers-settings", { secondComputer: label });
      await page.goto(base);
      await wait(6000);
      await thread(T.report);
      await openSidebar();
      await shot("sidebar-computers", { secondComputer: label });
      for (const [name, title] of [["second", "Repair the antenna"], ["second-plain", "Read the ridge thermometer"], ["own", "Count the west shelf"]]) {
        const l = vis(page.getByText(title, { exact: true }));
        if (!(await has(l))) {
          (facts["computers-missing"] ??= []).push(`row of ${title}`);
          continue;
        }
        await l.scrollIntoViewIfNeeded({ timeout: 1500 }).catch(() => {});
        await wait(500);
        await shot(`sidebar-computers-${name}`);
      }
      await closeSidebar();
    } finally {
      console.log(run("stop.mjs").trim());
    }
  },
};

const pairToken = () => {
  const o = cli(S.tree, "auth", "pairing", "create", "--base-dir", HOME, "--ttl", "1h", "--json");
  const j = JSON.parse(o.slice(o.indexOf("{")));
  return j.credential ?? j.token;
};
try {
  await page.goto(`${base}/pair`);
  await wait(2500);
  await shot("pair");
  await page.goto("about:blank");
  await page.goto(`${base}/pair#token=${pairToken()}`);
  await page.waitForURL((u) => !u.pathname.startsWith("/pair"), { timeout: 30000 });
  await wait(6000);
  await shot("first-page");
  await press(btn("Dismiss provider notification"), "provider notification");
  for (const [name, run] of Object.entries(scenes)) {
    if (only && !only.includes(name)) continue;
    current = name;
    try {
      await run();
    } catch (e) {
      facts[`${name}-FAILED`] = { failed: String(e).slice(0, 500) };
      console.log("FAILED", name, String(e).slice(0, 300));
      await page.goto(base).catch(() => {});
      await wait(3000);
    }
    await page.setViewportSize(VP);
  }
} finally {
  save("facts.json", facts);
  save("errors.json", errors);
  save("outside.json", [...outside]);
  await b.close();
}
process.exit(0);
