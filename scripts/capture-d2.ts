#!/usr/bin/env node
/**
 * Capture-only (not for merge): takes the phone pictures of the pinned approvals in the real app, against made-up
 * servers. Each picture is its own step: it logs, shoots and goes on also when the wanted state does not appear.
 * build | seeds | serve | part <small|normal> <picture...> | retry | summary
 */
// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off - Host-side simulator automation.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";

import {
  D2_THREADS,
  LONG_AGENT,
  prepareD2Threads,
  seedD2Requests,
  waitForD2Import,
  writeD2Settings,
} from "./capture-d2-fixture.ts";
import {
  ANDROID_PACKAGE as APP,
  buildIos,
  buildShowcasePairingUrl,
  collectIosDiagnostics,
  commandOutput,
  delay,
  IOS_APP_PATH,
  IOS_READY_FILENAME,
  iosAppContainer,
  issuePairingCredential,
  normalizeIosSimulator,
  readPngDimensions,
  runCommand,
  startShowcaseEnvironments,
  stopProcess,
  suppressIosSystemFollowUps,
  waitForPort,
  type ShowcaseEnvironment,
} from "./mobile-showcase.ts";
import { SHOWCASE_ENVIRONMENTS } from "./mobile-showcase-environment.ts";

const ROOT = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const OUT = NodePath.join(ROOT, "artifacts/capture-d2");
const RESULTS = NodePath.join(OUT, "results.txt");
const AXE = NodeProcess.env.AXE_PATH ?? "axe";
const PICTURE_LIMIT_MS = 9 * 60_000;

type Size = "small" | "normal";
const DEVICES: Readonly<Record<Size, ReadonlyArray<string>>> = {
  small: ["iPhone SE (3rd generation)", "iPhone SE (2nd generation)", "iPhone 13 mini"],
  normal: ["iPhone 16", "iPhone 15", "iPhone 15 Pro", "iPhone 17"],
};
const PICTURES: Readonly<Record<string, Size>> = {
  "1": "small",
  "2": "normal",
  "3": "normal",
  "6": "normal",
  "8": "normal",
  "5": "normal",
  "9": "small",
  "4": "small",
  "7": "small",
  "11": "normal",
  "12": "normal",
};

const say = (line: string) =>
  NodeProcess.stdout.write(`${new Date().toISOString().slice(11, 19)} ${line}\n`);
const record = async (line: string) => {
  say(line);
  await NodeFSP.mkdir(OUT, { recursive: true });
  await NodeFSP.appendFile(RESULTS, `${line}\n`);
};

async function withServers<A>(
  use: (environments: ReadonlyArray<ShowcaseEnvironment>) => Promise<A>,
  count: number = SHOWCASE_ENVIRONMENTS.length,
): Promise<A> {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "lecturn-capture-d2-"));
  const servers: NodeChildProcess.ChildProcess[] = [];
  const chosen = SHOWCASE_ENVIRONMENTS.slice(0, count);
  try {
    for (const { id } of chosen) await writeD2Settings(NodePath.join(root, "environments", id));
    const environments = await startShowcaseEnvironments(
      root,
      (server) => servers.push(server),
      chosen,
    );
    const first = environments[0];
    if (!first) throw new Error("no made-up server");
    // startShowcaseEnvironments tracks two starts for each server; the second one runs.
    await waitForD2Import(first.baseDir);
    const running = servers[1];
    if (running) await stopProcess(running);
    prepareD2Threads(first.baseDir);
    servers.push(first.start());
    await waitForPort(first.port, `${first.label} server`, 240_000);
    say(`SEEDS ${await seedD2Requests(first.baseDir)}`);
    return await use(environments);
  } finally {
    await Promise.all(servers.map((server) => stopProcess(server)));
    await NodeFSP.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

const pairingUrls = (environments: ReadonlyArray<ShowcaseEnvironment>) =>
  Promise.all(
    environments.map(async ({ baseDir, port }) =>
      buildShowcasePairingUrl("127.0.0.1", port, await issuePairingCredential(baseDir)),
    ),
  );

interface Node {
  readonly text: string;
  readonly value: string;
  readonly kind: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
interface Tree {
  readonly nodes: ReadonlyArray<Node>;
  readonly width: number;
  readonly height: number;
  readonly raw: string;
}
interface Check {
  readonly what: string;
  readonly ok: (tree: Tree) => boolean;
  /** Written down, but the picture counts as shown without it. */
  readonly note?: boolean;
}

export function readTree(raw: string): Tree {
  const nodes: Node[] = [];
  const walk = (value: unknown): void => {
    if (value === null || typeof value !== "object") return;
    if (Array.isArray(value)) return value.forEach(walk);
    const node = value as Record<string, unknown>;
    const frame = node.frame as { x: number; y: number; width: number; height: number } | undefined;
    if (frame && typeof frame.x === "number") {
      const text = (key: string) => (typeof node[key] === "string" ? (node[key] as string) : "");
      nodes.push({
        text: text("AXLabel") || text("title"),
        value: [text("AXValue"), text("placeholder"), text("help")].filter(Boolean).join(" | "),
        kind: `${text("type")} ${text("role")} ${text("role_description")}`,
        x: frame.x,
        y: frame.y,
        w: frame.width,
        h: frame.height,
      });
    }
    for (const child of Object.values(node)) if (typeof child === "object") walk(child);
  };
  try {
    walk(JSON.parse(raw));
  } catch {
    /* no tree, so no check passes */
  }
  const screen = nodes.find((node) => /Application/.test(node.kind)) ?? nodes[0];
  return { nodes, width: screen?.w ?? 0, height: screen?.h ?? 0, raw };
}

const find = (tree: Tree, pattern: RegExp) => tree.nodes.find((node) => pattern.test(node.text));
const inside = (tree: Tree, node: Node | undefined) =>
  node !== undefined &&
  node.h > 0 &&
  node.y >= 0 &&
  node.y + node.h <= tree.height + 1 &&
  node.x + node.w > 0 &&
  node.x < tree.width;
/** The message box: the lowest field. */
const box = (tree: Tree) =>
  tree.nodes
    .filter((node) => /TextArea|TextView|TextField/.test(node.kind) && !/Search/.test(node.kind))
    .toSorted((a, b) => b.y - a.y)[0];

const sees = (what: string, pattern: RegExp): Check => ({
  what,
  ok: (tree) => inside(tree, find(tree, pattern)),
});
const has = (what: string, pattern: RegExp, note = false): Check => ({
  what,
  ok: (tree) => tree.nodes.some((node) => pattern.test(node.text) || pattern.test(node.value)),
  note,
});
const lacks = (what: string, pattern: RegExp): Check => ({
  what: `no ${what}`,
  ok: (tree) =>
    tree.nodes.length > 5 &&
    !tree.nodes.some((node) => pattern.test(node.text) && inside(tree, node)),
});
const keyboard = (opened: boolean): Check => ({
  what: opened ? "keyboard open" : "keyboard closed",
  ok: (tree) => {
    const field = box(tree);
    if (!field) return false;
    return opened === field.y + field.h < tree.height - 170;
  },
});
const aboveBox = (what: string, pattern: RegExp): Check => ({
  what: `${what} above the message box`,
  ok: (tree) => {
    const [node, field] = [find(tree, pattern), box(tree)];
    return inside(tree, node) && field !== undefined && node!.y + node!.h <= field.y + 1;
  },
});
const sameQuotes = (text: string) =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&").replaceAll('"', '["“”„]');
const exactly = (text: string) => new RegExp(`^${sameQuotes(text)}$`);

const WORKING = has("running turn", /^Working for/);
const HIDE = sees("fold button", /^Hide request$/);
const NEXT = sees("arrow to the next request", /^Next request$/);
const NOTE = aboveBox("note", /^Messages you send leave this open$/);
const count = (text: string) => sees(`count ${text}`, exactly(text));
const BUTTONS = [/^Allow once$/, /^Allow session$/, /^Decline$/].map((pattern) =>
  aboveBox(`button ${pattern.source.slice(1, -1)}`, pattern),
);
const ASKED_A = sees("who asks (A)", exactly('Asked by background agent "Update the docs"'));
const ASKED_LONG = sees("who asks (long)", exactly(`Asked by background agent "${LONG_AGENT}"`));
const LONG_TEXT = has("long command", /check-links\.mjs/);
const FOLDED_A = /^Approval needed ["“]Update the docs["”] git push origin update-docs/;

class Phone {
  /** A step that ran out of time must not go on beside the next one. */
  stopped = false;

  readonly udid: string;
  readonly directory: string;
  readonly caches: string;
  /** The scene the app was last asked for; it does not answer the same request twice. */
  current: string;

  constructor(udid: string, directory: string, caches: string, current = "") {
    this.udid = udid;
    this.directory = directory;
    this.caches = caches;
    this.current = current;
  }

  private alive(): void {
    if (this.stopped) throw new Error("out of time");
  }

  async tree(): Promise<Tree> {
    this.alive();
    return readTree(
      await commandOutput(AXE, ["describe-ui", "--udid", this.udid], {
        timeout: 60_000,
        maxBuffer: 64 * 1024 * 1024,
      }).catch(() => ""),
    );
  }

  async axe(args: ReadonlyArray<string>): Promise<void> {
    this.alive();
    // Input sent right after the simulator settles is dropped without the pause.
    await commandOutput(AXE, [...args, "--udid", this.udid], {
      timeout: 60_000,
      env: { ...NodeProcess.env, AXE_HID_STABILIZATION_MS: "3000" },
    }).catch((error: unknown) => say(`axe ${args.join(" ")}: ${String(error).slice(0, 300)}`));
  }

  async until(ok: (tree: Tree) => boolean, limitMs: number): Promise<Tree> {
    const end = Date.now() + limitMs;
    for (;;) {
      const tree = await this.tree();
      if (ok(tree) || Date.now() > end) return tree;
      await delay(1_000);
    }
  }

  async tap(what: string, pick: (tree: Tree) => Node | undefined, limitMs = 30_000): Promise<void> {
    const node = pick(await this.until((tree) => inside(tree, pick(tree)), limitMs));
    if (!node) throw new Error(`nothing to tap for "${what}"`);
    say(`tap ${what} at ${JSON.stringify([node.x, node.y, node.w, node.h])}`);
    await this.axe([
      "tap",
      "-x",
      String(Math.round(node.x + node.w / 2)),
      "-y",
      String(Math.round(node.y + node.h / 2)),
    ]);
  }

  tapLabel(pattern: RegExp): Promise<void> {
    return this.tap(pattern.source, (tree) => find(tree, pattern));
  }

  /** Moves what is above the message box up, with a start on the card. */
  async scrollCard(distance = 0.3): Promise<void> {
    const tree = await this.tree();
    const bottom = (box(tree)?.y ?? tree.height * 0.85) - 40;
    const x = String(Math.round(tree.width * 0.5));
    await this.axe([
      "swipe",
      "--start-x",
      x,
      "--start-y",
      String(Math.round(bottom)),
      "--end-x",
      x,
      "--end-y",
      String(Math.round(Math.max(60, bottom - tree.height * distance))),
      "--duration",
      "0.5",
    ]);
    await delay(1_500);
  }

  async shoot(file: string, turn: boolean): Promise<void> {
    await runCommand("xcrun", ["simctl", "io", this.udid, "screenshot", file]);
    if (!turn) return;
    // Without a window the screen stays upright and the turned app lies on its side.
    const { width, height } = readPngDimensions(await NodeFSP.readFile(file));
    if (height > width) await runCommand("sips", ["--rotate", "270", file]);
  }

  /** One picture: waits for the wanted state, shoots, and looks again whether the state was still there. */
  async picture(
    name: string,
    about: string,
    checks: ReadonlyArray<Check>,
    { limitMs = 45_000, turn = false } = {},
  ): Promise<Tree> {
    const needed = checks.filter((check) => check.note !== true);
    const all = (tree: Tree) => needed.every((check) => check.ok(tree));
    await this.until(all, limitMs);
    await delay(1_500);
    const file = NodePath.join(this.directory, `picture-${name}.png`);
    const shot = await this.shoot(file, turn).then(
      () => "",
      (error: unknown) => `no screenshot: ${String(error).slice(0, 200)}; `,
    );
    const tree = await this.tree();
    await NodeFSP.writeFile(NodePath.join(this.directory, `picture-${name}.tree.json`), tree.raw);
    const missing = needed.filter((check) => !check.ok(tree)).map((check) => check.what);
    const notes = checks
      .filter((check) => check.note === true)
      .map((check) => `${check.what}: ${check.ok(tree) ? "yes" : "no"}`);
    const where = tree.nodes
      .filter((node) =>
        /^(Allow once|Hide request|Next request|Submit answers)$|^Approval (?:needed|from)|^Genehmigung/.test(
          node.text,
        ),
      )
      .map(
        (node) =>
          `${node.text.slice(0, 24)}@${Math.round(node.x)},${Math.round(node.y)} ${Math.round(node.w)}x${Math.round(node.h)}`,
      );
    const field = box(tree);
    await record(
      `${name.padEnd(4)} ${missing.length === 0 && shot === "" ? "shown    " : "not shown"} ${about} | ${shot}${
        missing.length === 0
          ? `seen: ${needed.map((check) => check.what).join(", ")}`
          : `MISSING: ${missing.join(", ")}`
      }${notes.length > 0 ? ` | ${notes.join(", ")}` : ""} | screen ${tree.width}x${tree.height}, box y ${field ? Math.round(field.y) : "-"}, ${where.join("; ")}`,
    );
    return tree;
  }

  /** Small pictures of each change on the screen while `act` runs, named by the time since the start. */
  async film(name: string, act: () => Promise<void>): Promise<void> {
    const folder = NodePath.join(this.directory, `film-${name}`);
    await NodeFSP.mkdir(folder, { recursive: true });
    const child = NodeChildProcess.spawn(
      AXE,
      [
        "stream-video",
        "--udid",
        this.udid,
        "--format",
        "raw",
        "--fps",
        "20",
        "--quality",
        "70",
        "--scale",
        "0.5",
      ],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    const writes: Promise<void>[] = [];
    let held: Buffer = Buffer.alloc(0);
    let before: Buffer | null = null;
    let first = 0;
    let kept = 0;
    child.on("error", () => undefined);
    child.stdout.on("data", (data: Buffer) => {
      held = Buffer.concat([held, data]);
      // A length of four bytes, then a JPEG.
      while (held.length >= 4 && held.length >= 4 + held.readUInt32BE(0)) {
        const end = 4 + held.readUInt32BE(0);
        const frame = Buffer.from(held.subarray(4, end));
        held = held.subarray(end);
        if (first === 0) first = Date.now();
        if (before?.equals(frame) || kept >= 200) continue;
        before = frame;
        kept += 1;
        const at = String(Date.now() - first).padStart(6, "0");
        writes.push(NodeFSP.writeFile(NodePath.join(folder, `${at}-ms.jpg`), frame));
      }
    });
    const end = Date.now() + 45_000;
    while (first === 0 && Date.now() < end) {
      await delay(100);
    }
    try {
      await act();
      await delay(4_000);
    } finally {
      await stopProcess(child);
      await Promise.allSettled(writes);
      await record(
        `     film ${name}: ${kept} changed pictures${first === 0 ? " (the stream did not start)" : ""}`,
      );
    }
  }

  async scene(scene: string, limitMs: number): Promise<boolean> {
    this.alive();
    const ready = NodePath.join(this.caches, IOS_READY_FILENAME);
    await NodeFSP.rm(ready, { force: true });
    await NodeFSP.writeFile(NodePath.join(this.caches, "LecturnShowcaseScene"), scene);
    this.current = "";
    const end = Date.now() + limitMs;
    while (Date.now() < end) {
      if ((await NodeFSP.readFile(ready, "utf8").catch(() => "")).trim() === scene) {
        this.current = scene;
        return true;
      }
      await delay(500);
    }
    return false;
  }

  /** From the list into the picture's own thread, so nothing of the last picture is left on the screen. */
  async open(
    scene: (typeof D2_THREADS)[number]["id"],
    { dark = false, text = "large" } = {},
  ): Promise<void> {
    if (this.current !== "threads" && !(await this.scene("threads", 60_000))) {
      say("the list was not reached");
    }
    await runCommand("xcrun", ["simctl", "ui", this.udid, "appearance", dark ? "dark" : "light"]);
    await runCommand("xcrun", ["simctl", "ui", this.udid, "content_size", text]);
    await delay(2_500);
    for (let round = 1; round <= 3; round += 1) {
      if (await this.scene(scene, 60_000)) return;
      say(`${scene} did not open, round ${round}`);
      await this.scene("threads", 30_000);
    }
    throw new Error(`the thread ${scene} did not open`);
  }

  async openKeyboard(): Promise<void> {
    for (let round = 1; round <= 3; round += 1) {
      await this.tap("message box", box);
      if (keyboard(true).ok(await this.until(keyboard(true).ok, 8_000))) return;
    }
    say("the keyboard did not open");
  }

  /** Scrolls until `pattern` lies above the message box, or nothing moves any more. */
  async scrollTo(pattern: RegExp): Promise<void> {
    const visible = aboveBox("", pattern);
    for (let round = 0; round < 7; round += 1) {
      if (visible.ok(await this.tree())) return;
      await this.scrollCard();
    }
  }
}

const REDIRECT = /^Send a message to decline and redirect the agent/;
const STEPS: Readonly<Record<string, (phone: Phone) => Promise<void>>> = {
  "1": async (phone) => {
    await phone.open("d2-long");
    await phone.picture("1a", "small, long command, turn runs, top", [
      ASKED_LONG,
      LONG_TEXT,
      HIDE,
      WORKING,
      keyboard(false),
    ]);
    await phone.scrollTo(/^Messages you send leave this open$/);
    await phone.picture(
      "1b",
      "small, long command, scrolled to the end",
      [...BUTTONS, NOTE, keyboard(false)],
      { limitMs: 10_000 },
    );
  },
  "2": async (phone) => {
    await phone.open("d2-plain");
    await phone.picture("2", "normal, one pinned request, no turn", [
      ASKED_A,
      sees("command A", /git push origin update-docs/),
      ...BUTTONS,
      NOTE,
      HIDE,
      lacks("running turn", /^Working for/),
      lacks("arrow", /^Next request$/),
      keyboard(false),
    ]);
  },
  "3": async (phone) => {
    await phone.open("d2-typing");
    await phone.openKeyboard();
    await phone.picture("3", "normal, keyboard open, folded", [
      aboveBox("folded line", FOLDED_A),
      keyboard(true),
      has("half a sentence", /Please also look at the/),
      lacks("open card", /^Hide request$/),
    ]);
  },
  "4": async (phone) => {
    await phone.open("d2-german", { dark: true });
    await phone.openKeyboard();
    await phone.picture("4", "small, German, dark, keyboard open, folded", [
      aboveBox("folded line", /^Genehmigung erforderlich ["“„]Check every link/),
      keyboard(true),
      has("half a sentence", /Bitte sieh dir auch/),
    ]);
  },
  "5": async (phone) => {
    await phone.open("d2-three");
    await phone.tapLabel(/^Next request$/);
    const button = (tree: Tree) => find(tree, /^Allow once$/)?.y;
    const two = await phone.picture("5a", "normal, 2 of 3", [
      count("2/3"),
      sees("who asks (B)", exactly('Asked by background agent "Run the tests"')),
      NEXT,
      HIDE,
      ...BUTTONS,
    ]);
    await phone.tapLabel(/^Next request$/);
    const three = await phone.picture("5b", "normal, 3 of 3 after the arrow", [
      count("3/3"),
      sees("who asks (C)", /^Asked by a background agent$/),
      NEXT,
      HIDE,
      ...BUTTONS,
    ]);
    await record(`     5: "Allow once" at y ${button(two)} on 2/3, at y ${button(three)} on 3/3`);
  },
  "6": async (phone) => {
    await phone.open("d2-own");
    await phone.picture("6", "normal, the turn's own request first", [
      count("1/2"),
      sees("own command", /mkdir build-output/),
      sees("button Allow once", /^Allow once$/),
      lacks("arrow", /^Next request$/),
      lacks("fold button", /^Hide request$/),
      has(
        "hint to send feedback",
        /^Send feedback to decline this request|\| Send feedback to decline/,
        true,
      ),
      has("hint to redirect", REDIRECT, true),
    ]);
  },
  "7": async (phone) => {
    await phone.open("d2-large", { text: "accessibility-extra-extra-extra-large" });
    await phone.picture("7a", "small, largest text, open", [count("1/2"), NEXT, HIDE]);
    await phone.tapLabel(/^Hide request$/);
    await phone.picture("7b", "small, largest text, folded", [
      aboveBox("folded line", /^Approval needed ["“]Update the docs["”].*, 2 requests$/),
      lacks("open card", /^Hide request$/),
    ]);
    await phone.tapLabel(FOLDED_A);
    await phone.scrollTo(/^Messages you send leave this open$/);
    await phone.picture("7c", "small, largest text, scrolled to the end", [NOTE], {
      limitMs: 10_000,
    });
  },
  "8": async (phone) => {
    await phone.open("d2-question");
    await phone.picture("8a", "normal, question card, the request as a row", [
      sees("question card", /^Fill in the pending answers$|^Collapse user input$/),
      sees("button Submit answers", /^Submit answers$/),
      has("first question", /How long should the summary be/),
      has("row of request A", /git push origin update-docs/),
      lacks("pinned card", /^Hide request$/),
      lacks("folded line", FOLDED_A),
    ]);
    await answer(phone, [/^Short\b/, /^Plain\b/]);
    await phone.picture("8b", "normal, question answered, the request is back", [
      ASKED_A,
      HIDE,
      ...BUTTONS,
      lacks("question card", /^Submit answers$/),
    ]);
  },
  "9": async (phone) => {
    await phone.open("d2-stack");
    await phone.picture("9a", "small, child's request, pinned request, queue, turn runs", [
      has("child's request", /^Approval from Guide images$/),
      has("pinned request A", /Asked by background agent ["“]Update the docs/),
      has("queue pill", /^Open queue, 1 message|^1 queued$/),
      WORKING,
    ]);
    await phone.scrollTo(/^Messages you send leave this open$/);
    await phone.picture("9b", "small, the same, scrolled to the end", [NOTE], { limitMs: 10_000 });
  },
  "11": async (phone) => {
    await phone.open("d2-wide");
    await phone.picture(
      "11",
      "normal, landscape, long command, open",
      [
        { what: "landscape", ok: (tree) => tree.width > tree.height },
        has("who asks (long)", exactly(`Asked by background agent "${LONG_AGENT}"`)),
        LONG_TEXT,
        has("fold button", /^Hide request$/),
      ],
      { turn: true },
    );
  },
  "12": async (phone) => {
    await phone.open("d2-fold");
    await phone.openKeyboard();
    await phone.picture("12a", "normal, folded, keyboard open", [
      aboveBox("folded line", FOLDED_A),
      keyboard(true),
    ]);
    await phone.film("12-unfold", () => phone.tapLabel(FOLDED_A));
    await phone.picture("12b", "normal, unfolded, keyboard closed", [
      ASKED_A,
      HIDE,
      ...BUTTONS,
      keyboard(false),
    ]);
    await phone.open("d2-next");
    await phone.picture("12c", "normal, question one", [
      has("question one", /How long should the summary be/),
      sees("button Submit answers", /^Submit answers$/),
    ]);
    await phone.film("12-next-question", () => answer(phone, [/^Short\b/]));
    await phone.picture("12d", "normal, question two in its place", [
      has("question two", /Which color should the headings have/),
      sees("button Submit answers", /^Submit answers$/),
    ]);
  },
};

async function answer(phone: Phone, options: ReadonlyArray<RegExp>): Promise<void> {
  for (const option of options) {
    const submit = (tree: Tree) => find(tree, /^Submit answers$/);
    const within = (tree: Tree) => {
      const [node, limit] = [find(tree, option), submit(tree)];
      return node !== undefined && limit !== undefined && node.y > 60 && node.y + node.h <= limit.y;
    };
    for (let round = 0; round < 5 && !within(await phone.tree()); round += 1) {
      const tree = await phone.tree();
      const end = submit(tree)?.y ?? tree.height * 0.7;
      const x = String(Math.round(tree.width / 2));
      await phone.axe([
        "swipe",
        "--start-x",
        x,
        "--start-y",
        String(Math.round(end - 30)),
        "--end-x",
        x,
        "--end-y",
        String(Math.round(end - 230)),
        "--duration",
        "0.5",
      ]);
      await delay(1_500);
    }
    await phone.tapLabel(option);
  }
  await phone.tapLabel(/^Submit answers$/);
}

async function createPhone(size: Size): Promise<{ udid: string; name: string }> {
  for (const name of DEVICES[size]) {
    const udid = await commandOutput("xcrun", ["simctl", "create", `Capture ${name}`, name]).then(
      (out) => out.trim(),
      (error: unknown) => {
        say(`no ${name}: ${String(error).slice(0, 200)}`);
        return "";
      },
    );
    if (udid) return { udid, name };
  }
  throw new Error(`the image has none of ${DEVICES[size].join(", ")}`);
}

const simctl = (...args: string[]) => runCommand("xcrun", ["simctl", ...args]);

async function capturePart(size: Size, pictures: ReadonlyArray<string>, round = ""): Promise<void> {
  await withServers(async (environments) => {
    const { udid, name } = await createPhone(size);
    const directory = NodePath.join(OUT, `${size}${round}`);
    await NodeFSP.mkdir(directory, { recursive: true });
    NodeProcess.env.LECTURN_SHOWCASE_DIAGNOSTICS_DIR = NodePath.join(directory, "diagnostics");
    try {
      await suppressIosSystemFollowUps(udid);
      await simctl("boot", udid);
      await simctl("bootstatus", udid, "-b");
      await normalizeIosSimulator("light", udid);
      const settings: ReadonlyArray<readonly [string, string, string]> = [
        // The simulator counts as one with a keyboard of its own and would hide the one on the screen.
        ["com.apple.keyboard.preferences", "AutomaticMinimizationEnabled", "NO"],
        ["com.apple.Preferences", "AutomaticMinimizationEnabled", "NO"],
        // The first keyboard of a new phone otherwise explains typing by swiping.
        ["com.apple.keyboard.preferences", "DidShowContinuousPathIntroduction", "YES"],
        ["com.apple.Preferences", "DidShowContinuousPathIntroduction", "YES"],
      ];
      for (const [domain, key, value] of settings) {
        await simctl("spawn", udid, "defaults", "write", domain, key, "-bool", value).catch(
          (error: unknown) => say(String(error)),
        );
      }
      await simctl("install", udid, IOS_APP_PATH);
      const caches = NodePath.join(await iosAppContainer(udid), "Library/Caches");
      await NodeFSP.mkdir(caches, { recursive: true });
      const phone = new Phone(udid, directory, caches);
      const launch = async () => {
        await simctl(
          "launch",
          "--terminate-running-process",
          udid,
          APP,
          "--showcasePairingUrl",
          JSON.stringify(await pairingUrls(environments)),
          "--showcaseScene",
          "threads",
          "--showcaseTheme",
          "lecturn",
          "--showcaseOrientation",
          "portrait",
        );
      };
      let ready = false;
      // A slow server can use up a pairing code after the app gave up on it; only fresh codes help then.
      for (let start = 1; start <= 4 && !ready; start += 1) {
        await launch().catch(() => say(`start ${start} failed`));
        ready = await phone.scene("threads", 240_000);
        say(`start ${start} of the app: ${ready ? "ready" : "not ready after 4 minutes"}`);
      }
      const sample = NodePath.join(directory, "start.png");
      await phone.shoot(sample, false);
      const png = readPngDimensions(await NodeFSP.readFile(sample));
      const { width, height } = await phone.tree();
      await record(
        `PHONE ${size}${round}: ${name}, ${width}x${height} points, ${png.width}x${png.height} pixels, ${(await commandOutput("xcrun", ["simctl", "spawn", udid, "sw_vers", "-productVersion"]).catch(() => "?")).trim()}`,
      );
      let current = phone.current;
      for (const picture of pictures) {
        const step = STEPS[picture];
        if (!step) throw new Error(`there is no picture ${picture}`);
        say(`PICTURE ${picture}`);
        let timer: NodeJS.Timeout | undefined;
        const own = new Phone(udid, directory, caches, current);
        await Promise.race([
          step(own),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error("out of time")), PICTURE_LIMIT_MS);
          }),
        ])
          .catch(async (error: unknown) => {
            await record(
              `${picture.padEnd(4)} not shown stopped: ${error instanceof Error ? error.message : String(error)}`,
            );
            await collectIosDiagnostics(udid, `picture-${picture}`);
          })
          .finally(() => clearTimeout(timer));
        own.stopped = true;
        current = own.current;
      }
    } finally {
      await simctl("shutdown", udid).catch(() => undefined);
      await simctl("delete", udid).catch(() => undefined);
    }
  });
}

/** Pictures with a line "not shown" in the last look at each, or without any line. */
export function missingPictures(results: string): string[] {
  return Object.keys(PICTURES).filter((picture) => {
    const last = new Map<string, boolean>();
    for (const line of results.split("\n")) {
      if (line.startsWith("SECOND LOOK at ") && line.slice(15).split(", ").includes(picture)) {
        last.clear();
      }
      const match = /^(\d+)([a-d]?) +(shown|not shown) /.exec(line);
      if (match?.[1] === picture) last.set(match[2] ?? "", match[3] === "shown");
    }
    return last.size === 0 || [...last.values()].includes(false);
  });
}

async function main(): Promise<void> {
  const [command, ...rest] = NodeProcess.argv.slice(2);
  if (NodeProcess.env.LECTURN_CAPTURE_D2 !== "1") throw new Error("set LECTURN_CAPTURE_D2=1");
  switch (command) {
    case "build":
      say(`built ${await buildIos()}`);
      return;
    case "seeds":
      await withServers(async () => undefined, 1);
      return;
    case "serve":
      await withServers(async (environments) => {
        say(`PAIR ${(await pairingUrls(environments)).join(" ")}`);
        say(`DATA ${environments[0]?.baseDir}`);
        await new Promise<void>((resolve) => process.once("SIGTERM", () => resolve()));
      }, 1);
      return;
    case "part":
      await capturePart(rest[0] as Size, rest.slice(1));
      return;
    case "retry": {
      const missing = missingPictures(await NodeFSP.readFile(RESULTS, "utf8").catch(() => ""));
      say(`again: ${missing.join(" ") || "nothing"}`);
      for (const size of ["small", "normal"] as const) {
        const pictures = missing.filter((picture) => PICTURES[picture] === size);
        if (pictures.length === 0) continue;
        await record(`SECOND LOOK at ${pictures.join(", ")}`);
        await capturePart(size, pictures, "-again").catch((error: unknown) =>
          record(`part stopped: ${String(error)}`),
        );
      }
      return;
    }
    case "summary": {
      const results = await NodeFSP.readFile(RESULTS, "utf8").catch(() => "");
      const missing = missingPictures(results);
      const text = `${results}\nPicture 10 is Android and not part of this run.\nNOT SHOWN: ${missing.join(", ") || "none"}\n`;
      NodeProcess.stdout.write(text);
      if (NodeProcess.env.GITHUB_STEP_SUMMARY) {
        await NodeFSP.appendFile(NodeProcess.env.GITHUB_STEP_SUMMARY, `\`\`\`\n${text}\`\`\`\n`);
      }
      if (missing.length > 0) NodeProcess.exit(1);
      return;
    }
    default:
      throw new Error("build | seeds | serve | part <small|normal> <picture...> | retry | summary");
  }
}

if (import.meta.main) {
  void main().catch((error: unknown) => {
    NodeProcess.stderr.write(
      `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
    NodeProcess.exit(1);
  });
}
