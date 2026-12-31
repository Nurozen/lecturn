// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off - This host-side fixture creates an isolated local Lecturn environment.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeUtil from "node:util";
import * as NodeZlib from "node:zlib";

import { BUILD_MIGRATION_HEAD } from "../apps/server/src/persistence/databaseMigrationHead.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

export const SHOWCASE_PROJECT_ID = "lecturn";
export const SHOWCASE_THREAD_ID = "remote-command-center";
export const SHOWCASE_TERMINAL_ID = "term-1";
export const SHOWCASE_WATCH_ID = "showcase-remote-handoff";
// Capture-only (batch-001704): a ZIP attachment on the showcase request (#19463).
export const SHOWCASE_ZIP_ATTACHMENT_ID = "remote-command-center-5a1d0c3e-0b7e-4f2a-9c41-7d2e8b6f1a90-zip";
export const SHOWCASE_ZIP_NAME = "handoff-logs.zip";
const SHOWCASE_ZIP_ENTRIES: ReadonlyArray<readonly [string, string]> = [
  ["handoff-logs/README.md", "# Handoff logs\n\nCaptured from the remote command center run.\n"],
  ["handoff-logs/terminal/term-1.log", "vpr dev\nVITE ready in 1.24s\n612 passed, 2 warnings, 0 failed\n"],
  ["handoff-logs/diff/remote-handoff.patch", "--- a/apps/mobile/src/Stack.tsx\n+++ b/apps/mobile/src/Stack.tsx\n@@ -42 +42 @@\n-  handoff()\n+  handoff(thread)\n"],
  ["handoff-logs/notes/checklist.txt", "1. Keep the terminal\n2. Keep the diff\n3. Land before the train of thought wanders\n"],
];

/** Capture-only: a stored (uncompressed) ZIP archive, enough for the archive reader. */
export function showcaseZipArchive(): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of SHOWCASE_ZIP_ENTRIES) {
    const nameBytes = Buffer.from(name, "utf8");
    const data = Buffer.from(text, "utf8");
    const crc = NodeZlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x5a21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x5a21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const centralDirectory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(SHOWCASE_ZIP_ENTRIES.length, 8);
  end.writeUInt16LE(SHOWCASE_ZIP_ENTRIES.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralDirectory, end]);
}

export const SHOWCASE_SCENES = [
  // Capture-only (batch-d4000a).
  "issues", "issues-menu", "issues-views", "issues-leave", "pulls-views", "issue", "pr-diff", "pr-large", "pr-large-open", "source-control-github", "issue-tracker", "approval", "squire-home", "squire-slash", "composer-slash", "status-rows",
  // Capture-only (batch-b2da7f).
  "git-overview-end", "git-commit", "git-commit-kb", "git-commit-end", "git-branches-list", "git-branches-kb", "git-branches-end", "thread-prs", "thread-prs-end", "thread-prs-link", "queue-sheet", "queue-sheet-end", "agents-sheet", "agents-sheet-end", "work-sheet", "comment-kb", "pr-edit", "pr-edit-kb", "pr-inline-kb", "pr-review-kb", "pr-reviewers-kb", "pr-labels-kb", "pr-filter-kb", "pr-files-end", "thread-settings-end", "thread-settings-kb", "add-environment-kb", "code-tall", "code-tall-mid", "quote-press", "quote-after", "ref-links", "steer-fold", "steer-open", "mcp-card", "secret-card", "secret-typed", "secret-shown", "question-tall", "question-tall-end", "terminal-font", "filter-project", "filter-new", "filter-clear", "review-refresh", "pr-back", "back-pulls", "back-usage", "link-settings", "cold-start", "device-approval", "apps-search", "apps-open", "apps-back",
  "threads",
  "thread",
  "terminal",
  "review",
  "environments",
  "pr-watch",
  "agent-activity",
  "settings",
  "apps",
  "pulls",
  "usage",
  "scheduled-tasks",
  "scheduled-task-new",
  "environment-detail",
  "maintenance",
  "pull-request",
  "usage-tab",
  "new-task",
  "draft",
  "add-project",
  "add-import",
  "add-stave",
  "app-threads",
  "undo",
  "drafts-swipe",
  "add-account",
  "settings-back",
  "settings-select",
  "search-back",
  "thread-open",
  "thread-back",
  "decisions",
  "decisions-back",
  "pr-watch-back",
  "settings-search",
  "composer-long",
  "composer-open",
  "settings-appearance",
  "settings-notifications",
  "settings-threads",
  "settings-providers",
  "settings-about",
  "settings-navigation",
  "settings-projects",
  "git-sheet",
  "draft-long",
  "settings-end",
  "settings-threads-end",
  "settings-general",
  "settings-labs",
  "settings-microphone",
  "settings-environments",
  "connections",
  "zip",
  "settings-labs-on",
  "connections-end",
  "pr-actions",
  "thread-menu",
  "composer-mic",
  // Capture-only (batch-93ac95): bar-refactor scenes (AppBar menus, sheets, fork pages).
  "home-filter",
  "thread-git",
  "thread-terminal",
  "thread-actions",
  "review-comment",
  "git-branches",
  "git-confirm",
  "browser",
  "settings-voice",
  "settings-voice-models",
  "settings-legal",
  "add-folders",
  "add-sessions",
  "squire",
  "squire-room",
  "thread-settings",
  "pr-files",
  "add-environment",
  "review-files",
  "pr-reviewers",
  "contextual",
  "decisions",
  // Capture-only (batch-a6f2ac): lexer scenes.
  "code-thread",
  "code-file",
  "code-file-py",
  // Capture-only (batch-89fa7d): native Markdown, review section switch, filter pills, scheduled task.
  "md-thread",
  "md-media",
  "md-image",
  "review-switch",
  "home-pill",
  "home-pill-closed",
  "pulls-pill",
  "pulls-pill-closed",
  "settings-scheduled-new",
  // Capture-only (batch-89fa7d v4): the fixture thread whose server interaction mode is plan.
  "plan-thread",
  // Capture-only (batch-112b85): components/ui primitives, feed scroll, model chip, native menus.
  "catalog", "catalog-forms", "catalog-feedback", "catalog-dialog", "catalog-prompt", "catalog-sheet", "pr-review", "scheduled-thread", "code-file-select", "image-open", "feed", "feed-up", "feed-expand", "feed-collapse", "composer-model", "composer-at", "terminal-menu", "terminal-select", "home-search", "home-search-late", "feed-time", "thread-snooze", "thread-autosettle", "snooze-custom", "nav-flip", "thread-kb", "thread-kb-closed", "composer-chips", "message-chips", "dpop-upgrade", "dpop-relaunch", "svg-marker",
  // Capture-only (batch-7c1d58): voice picker, split button, PDF, Files sheet, tool commands, large text, Stave.
  "voice-env", "voice-method", "snooze-duration", "split-button", "split-menu", "pdf-file", "pdf-zoom", "pdf-open", "files-sheet", "files-scroll", "tool-commands", "tool-command-open", "usage-large", "rail-sidebar", "add-project-stave", "stave-space", "stave-saga",
  // Capture-only (batch-e41a7c): settings language, compaction, question previews, long terminal, empty sidebar, accounts, swipe labels.
  "lang-de", "lang-ja", "lang-page", "lang-es-page", "lang-es-settings", "lang-es-fork", "lang-en", "settings-source-control", "compact-notice", "compact-kept", "question-preview", "question-preview-end", "terminal-long", "terminal-long-up", "search-empty", "no-env", "home-accounts", "accounts-working", "lang-en-wait", "shelf-snoozed", "thread-swipe", "swipe-large", "pr-review-end", "code-jump", "command-palette", "command-palette-end", "command-palette-type", "arrange", "arrange-drag", "pr-filter", "pr-labels",
] as const;
export type ShowcaseScene = (typeof SHOWCASE_SCENES)[number];

const MODEL_SELECTION = JSON.stringify({ instanceId: "codex", model: "gpt-5.4" });
const PROJECT_SCRIPTS = JSON.stringify([
  {
    id: "dev",
    name: "Dev",
    command: "pnpm dev",
    icon: "play",
    runOnWorktreeCreate: false,
  },
  {
    id: "test",
    name: "Tests",
    command: "pnpm test",
    icon: "test",
    runOnWorktreeCreate: false,
  },
]);

const SHOWCASE_TERMINAL_PROMPT =
  "\u001b[1;32m→\u001b[0m \u001b[1;36mlecturn\u001b[0m \u001b[1;34mgit:(\u001b[1;31mfeat/remote-command-center\u001b[1;34m)\u001b[0m \u001b[1;33m✗\u001b[0m ";

const SHOWCASE_TERMINAL_BUFFER = [
  `${SHOWCASE_TERMINAL_PROMPT}vpr dev`,
  "",
  "  \u001b[1;32mVITE\u001b[0m \u001b[32mv7.1.1\u001b[0m  \u001b[2mready in\u001b[0m \u001b[1m1.24s\u001b[0m",
  "",
  "  \u001b[32m→\u001b[0m  \u001b[2mLocal:\u001b[0m    \u001b[4;36mhttp://127.0.0.1:5173/\u001b[0m",
  "  \u001b[32m→\u001b[0m  \u001b[2mNetwork:\u001b[0m  \u001b[4;36mhttp://192.168.1.24:5173/\u001b[0m",
  "  \u001b[32m→\u001b[0m  \u001b[2mProject:\u001b[0m  \u001b[1mlecturn\u001b[0m \u001b[2m(~/Code/lecturn)\u001b[0m",
  "",
  "  \u001b[32m✓ 612 passed\u001b[0m   \u001b[33m△ 2 warnings\u001b[0m   \u001b[31m✗ 0 failed\u001b[0m",
  "",
  "  \u001b[42;30m READY \u001b[0m \u001b[2mwatching for changes, press\u001b[0m \u001b[1mq\u001b[0m \u001b[2mto quit\u001b[0m",
  "",
  SHOWCASE_TERMINAL_PROMPT,
].join("\r\n");

const BASE_ENVIRONMENT_PRESENCE = `export function environmentLabel(count: number): string {
  return \`${"${count}"} environments\`;
}
`;

const UPDATED_ENVIRONMENT_PRESENCE = `const PULSE = ["✦", "✧", "·", "✧"] as const;

export function environmentLabel(connected: number, total: number, frame: number): string {
  const pulse = PULSE[frame % PULSE.length];
  return \`${"${pulse} ${connected}/${total}"} ready\`;
}
`;

const REMOTE_HANDOFF_CARD = `import { View, Text } from "react-native";

export function RemoteHandoffCard(props: { machine: string; latencyMs: number }) {
  return (
    <View className="rounded-2xl bg-surface-2 p-4">
      <Text className="font-semibold">Ready on {props.machine}</Text>
      <Text className="text-success">Handoff in {props.latencyMs}ms</Text>
    </View>
  );
}
`;

// Capture-only (batch-89fa7d): a small committed PNG for the Markdown image (#29598 long-press).
function showcaseHandoffMapPng(): Buffer {
  const [width, height] = [320, 160];
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const node = [60, 160, 260].some((cx) => (x - cx) ** 2 + (y - 80) ** 2 < 26 ** 2);
      const link = Math.abs(y - 80) < 3 && x > 60 && x < 260;
      const o = y * (width * 3 + 1) + 1 + x * 3;
      raw[o] = node ? 240 : link ? 200 : 30 + Math.round((x / width) * 60);
      raw[o + 1] = node ? 170 : link ? 200 : 40 + Math.round((y / height) * 50);
      raw[o + 2] = node ? 60 : link ? 210 : 90;
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, "ascii");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(NodeZlib.crc32(Buffer.concat([head.subarray(4), data])), 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", NodeZlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// Capture-only (batch-7c1d58): a three page PDF with text, a link and a drawing.
export function showcasePdf(): Buffer {
  const pages = [1, 2, 3].map((page) =>
    [
      "BT /F1 26 Tf 60 720 Td (Handoff budget) Tj ET",
      `BT /F1 13 Tf 60 690 Td (Page ${page} of 3. Every machine takes over in under 250 ms.) Tj ET`,
      "BT /F1 13 Tf 60 660 Td (Open the checklist: https://example.test/handoff) Tj ET",
      "0.76 0.38 0.18 rg 60 420 200 160 re f 0.12 0.16 0.27 rg 280 420 200 160 re f",
      ...Array.from({ length: 14 }, (_, i) => `BT /F1 11 Tf 60 ${380 - i * 20} Td (Machine ${i + 1}: accepted, terminal kept, diff kept, ${120 + i * 9 + page} ms) Tj ET`),
    ].join("\n"),
  );
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count 3 /Kids [${pages.map((_, i) => `${5 + i * 2} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Annot /Subtype /Link /Rect [55 650 420 680] /Border [0 0 0] /A << /S /URI /URI (https://example.test/handoff) >> >>",
    ...pages.flatMap((content, i) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Annots [4 0 R] /Contents ${6 + i * 2} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    ]),
  ];
  let text = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const offset = text.length;
    text += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = text.length;
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  text += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(text, "latin1");
}

// Capture-only (batch-a6f2ac): a committed Python source for the lexer's file view.
const HANDOFF_REPORT_PY = `"""Summarize remote handoffs for the release notes."""
from dataclasses import dataclass


@dataclass
class Handoff:
    machine: str
    latency_ms: int = 0

    def ready(self) -> bool:
        return self.latency_ms < 250  # under a quarter second


def report(handoffs: list[Handoff]) -> str:
    fast = [h.machine for h in handoffs if h.ready()]
    return f"{len(fast)}/{len(handoffs)} handoffs felt instant"
`;

const PROJECT_FAVICONS = {
  lecturn: await NodeFSP.readFile(
    new URL("../apps/web/public/lecturn-mark.svg", import.meta.url),
    "utf8",
  ),
  react: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="15" fill="#20232a"/>
  <g fill="none" stroke="#61dafb" stroke-width="2.8"><ellipse cx="32" cy="32" rx="25" ry="9"/><ellipse cx="32" cy="32" rx="25" ry="9" transform="rotate(60 32 32)"/><ellipse cx="32" cy="32" rx="25" ry="9" transform="rotate(120 32 32)"/></g>
  <circle cx="32" cy="32" r="4.8" fill="#61dafb"/>
</svg>`,
  linux: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="15" fill="#f7c948"/>
  <ellipse cx="32" cy="35" rx="17" ry="22" fill="#202124"/>
  <ellipse cx="32" cy="40" rx="12" ry="14" fill="#f5f5f2"/>
  <circle cx="27" cy="24" r="5" fill="white"/><circle cx="37" cy="24" r="5" fill="white"/>
  <circle cx="28" cy="25" r="2"/><circle cx="36" cy="25" r="2"/>
  <path d="M27 31l5-4 5 4-5 4z" fill="#f28c28"/><path d="M16 55h14l-7-5zM34 55h14l-7-5z" fill="#f28c28"/>
</svg>`,
} as const;

export const SHOWCASE_PROJECTS = [
  {
    id: "lecturn",
    title: "Lecturn",
    directory: "lecturn",
    repositoryUrl: "https://github.com/nurozen/lecturn.git",
    favicon: PROJECT_FAVICONS.lecturn,
  },
  {
    id: "react",
    title: "React",
    directory: "react",
    repositoryUrl: "https://github.com/facebook/react.git",
    favicon: PROJECT_FAVICONS.react,
  },
  {
    id: "linux",
    title: "Linux",
    directory: "linux",
    repositoryUrl: "https://github.com/torvalds/linux.git",
    favicon: PROJECT_FAVICONS.linux,
  },
] as const;

export const SHOWCASE_ENVIRONMENTS = [
  {
    id: "moonbase-terminal",
    label: "Moonbase Terminal",
    projectIds: ["lecturn"],
  },
  {
    id: "suspense-station",
    label: "Suspense Station",
    projectIds: ["react"],
  },
  {
    id: "kernel-cabin",
    label: "Kernel Cabin",
    projectIds: ["linux"],
  },
] as const;

export const SHOWCASE_THREADS = [
  {
    id: SHOWCASE_THREAD_ID,
    projectId: "lecturn",
    title: "Make remote coding feel local ✦",
    branch: "feat/remote-command-center",
    minutesAgo: 3,
    request:
      "Give Lecturn a remote-first command center. Make three machines feel one tap away, keep agent work in sync, and make every handoff feel instant. Start from [Terminal 1](t3-context://v1/terminal/term-1).",
    response:
      "## Remote command center\n\nEvery machine now feels **one tap away**. The handoff keeps the terminal and diff:\n\n```ts\nexport function handoff(thread: Thread): Handoff {\n  const terminal = thread.terminals.at(-1);\n  return { threadId: thread.id, terminal, at: Date.now() };\n}\n```\n\n### Checks\n\n- `pnpm test` in [README.md](README.md)\n- See [the docs](https://example.com/docs) for setup\n- Log: C:\\Users\\alex\\.lecturn\\_build\\handoff.log\n\nI touched `apps/mobile/src/Stack.tsx:42`: **612 tests passed**.",
  },
  {
    id: "pocket-command-center",
    projectId: "lecturn",
    title: process.env.CAPTURE_LONG_TITLE ? "Put the command center in your pocket, with every running thread, its approvals and the terminal in reach from the phone" : "Put the command center in your pocket",
    branch: "feat/pocket-command-center",
    minutesAgo: 21,
    state: "approval" as const,
    request: "Make switching between desktop, phone, and tablet feel like one continuous session.",
    response:
      "The handoff flow preserves the selected thread, terminal buffer, and working diff. The final motion treatment is ready for approval.",
  },
  {
    id: "buttery-suspense",
    projectId: "react",
    title: "Make Suspense transitions buttery",
    branch: "perf/buttery-suspense",
    minutesAgo: 12,
    state: "approval" as const,
    request:
      "Trace the last few dropped frames in nested Suspense transitions and make them disappear.",
    response:
      "Nested transitions now keep the previous screen visible until the next one is ready. The interaction is ready for review.",
  },
  {
    id: "hydration-haikus",
    projectId: "react",
    title: "Turn hydration warnings into haikus",
    branch: "dev/hydration-haikus",
    minutesAgo: 44,
    request:
      "Keep hydration errors precise, but make the development copy unexpectedly delightful.",
    response:
      "The diagnostics still lead with the exact mismatch and component stack. A tiny optional haiku now closes the expanded explanation.",
    snoozeMinutes: 90,
  },
  {
    id: "beautiful-boot",
    projectId: "linux",
    title: "Make boot logs oddly beautiful",
    branch: "feat/beautiful-boot",
    minutesAgo: 34,
    state: "plan" as const,
    request:
      "Design a clearer boot timeline that remains useful over serial and never hides kernel detail.",
    response:
      "The plan groups milestones without changing the underlying log stream, preserves plain-text output, and adds zero work to the hot path.",
  },
  {
    id: "patient-penguins",
    projectId: "linux",
    title: "Teach penguins to wait patiently",
    branch: "feat/patient-penguins",
    minutesAgo: 52,
    request: "Make delayed work easier to follow without adding noise to the scheduler trace.",
    response:
      "Delayed work now carries a concise reason through the trace, so the wait is legible without changing scheduling behavior.",
    snoozeMinutes: 8 * 60,
  },
  {
    id: "handoff-haptics",
    projectId: "lecturn",
    title: "Tune the handoff haptics",
    branch: "feat/handoff-haptics",
    minutesAgo: 5 * 60,
    settled: true,
    request: "Give the desktop-to-phone handoff a haptic that lands with the animation.",
    response:
      "The handoff now taps once as the thread lands and stays silent on failure, so the phone never celebrates a handoff that did not happen.\n\n![Handoff markers](docs/handoff-markers.svg)\n\nChecked by model:claudeAgent/claude-opus-5-5 and model:githubCopilot/gpt-5.4.",
  },
  {
    id: "streaming-shell",
    projectId: "react",
    title: "Stream the shell before the data",
    branch: "feat/streaming-shell",
    minutesAgo: 28 * 60,
    settled: true,
    request: "Get the app shell painted before any data request resolves.",
    response:
      "The shell now flushes on first byte and the data boundaries hydrate underneath it, so the first paint no longer waits on the slowest query.",
  },
  // Capture-only (batch-a6f2ac): a settled thread with fenced code in four languages for the lexer.
  {
    id: "lexer-tour",
    projectId: "lecturn",
    title: "Show the handoff helpers in four languages",
    branch: "docs/lexer-tour",
    minutesAgo: 3 * 24 * 60,
    settled: true,
    request: "Show the handoff helpers in Python, TSX, shell and a diff.",
    response:
      "Here they are:\n\n```python\ndef handoff(thread: dict, latency_ms: int = 42) -> str:\n    # Report the machine that took over.\n    return f\"{thread['id']} ready in {latency_ms} ms\"\n```\n\n```tsx\nexport const Badge = ({ count }: { count: number }) => (\n  <Text className=\"text-success\">{count} ready</Text>\n);\n```\n\n```bash\npnpm --filter mobile test && echo \"handoff ok\" # 612 passed\n```\n\n```diff\n-  return `${count} environments`;\n+  const pulse = PULSE[frame % PULSE.length];\n+  return `${pulse} ${connected}/${total} ready`;\n```",
  },
  // Capture-only (batch-89fa7d): settled threads for native Markdown: table cells with line
  // breaks (#29355), Mermaid and math fences (#32190), and an inline workspace image (#29598).
  {
    id: "md-tour",
    projectId: "lecturn",
    title: "Map the handoff in a table and a diagram",
    branch: "docs/md-tour",
    minutesAgo: 3 * 24 * 60 + 30,
    settled: true,
    request: "Summarize the machines in a table, then draw the handoff.",
    response:
      "| Machine | Handoff state |\n| --- | --- |\n| Moonbase | Terminal kept<br>Diff kept |\n| Kernel Cabin | Waiting<br>for review<br>since 9:40 |\n| Suspense Station | Ready |\n\n```mermaid\ngraph LR\n  Phone --> Moonbase\n  Moonbase --> Review\n  Review --> Merge\n```",
  },
  {
    id: "md-media",
    projectId: "lecturn",
    title: "Explain the handoff budget",
    branch: "docs/md-media",
    minutesAgo: 3 * 24 * 60 + 60,
    settled: true,
    request: "Give the latency budget as a formula, a helper and the map.",
    response:
      "The budget:\n\n```math\nT_{handoff} = t_{accept} - t_{send} \\le 250\\,\\mathrm{ms}\n```\n\n```ts\nconst ready = (ms: number) => ms <= 250;\n```\n\n![Handoff map](docs/handoff-map.png)",
  },
  {
    id: "quieter-oom",
    projectId: "linux",
    title: "Make the OOM killer explain itself",
    branch: "feat/quieter-oom",
    minutesAgo: 2 * 24 * 60,
    settled: true,
    request: "Make out-of-memory kills legible without adding a single allocation to the hot path.",
    response:
      "Kills now report the winning heuristic and the runner-up alongside the usual dump, assembled entirely from data the path already had.",
  },
] as const;

// Capture-only (batch-b2da7f): settled threads at the end of the list, only for the scenes that open them.
const TALL_CODE = Array.from({ length: 260 }, (_, i) => {
  const wide = i % 40 === 20 ? ` // ${"the handoff keeps its terminal, diff and scroll position; ".repeat(6).trim()}` : "";
  return `  machine${String(i + 1).padStart(3, "0")}: { ready: ${i % 3 !== 0}, latencyMs: ${90 + ((i * 37) % 160)} },${wide}`;
}).join("\n");
const CAPTURE_THREADS = [
  {
    scenes: /code-tall/, id: "tall-code", title: "Print the whole handoff table", request: "Print the table as one block.",
    response: `The table has 260 machines:\n\n\`\`\`ts\nexport const HANDOFFS = {\n${TALL_CODE}\n};\n\`\`\`\n\nEvery machine is listed.`,
  },
  {
    scenes: /quote-/, id: "quote-tour", title: "Quote the handoff rules", request: "Quote the rules before you change anything.",
    response:
      "The rules say:\n\n> **Keep the terminal.** A handoff never closes a running command, and the reader sees the same scroll position after it.\n>\n> Keep the diff. The next machine opens the review on the section that was open.\n>\n> 1. Send the thread\n> 2. Wait for the other machine\n> 3. Continue there\n\nNothing else needs a change.",
  },
  {
    scenes: /ref-links/, id: "ref-tour", title: "Link the handoff notes", request: "Link the notes you used.",
    response:
      "Start with [the handoff guide][guide], then read [the latency notes][latency].\n\n<details><summary>Sources</summary>\n\nThe second source is [the budget][budget].\n\n[guide]: https://example.test/handoff-guide\n[latency]: https://example.test/latency-notes\n\n</details>\n\nThe budget is also used [here][budget].\n\n[budget]: https://example.test/handoff-budget",
  },
  {
    scenes: /steer-/, id: "steer-tour", title: "Check the handoff while you steer", request: "Check the handoff on every machine.",
    response: "All three machines are ready. The slowest handoff took 212 ms, and I skipped the network test as you asked.",
  },
  {
    scenes: /mcp-card/, id: "mcp-tour", title: "Show the release board", request: "Show the release board.",
    response: "The board shows three releases. The mobile one waits for review.",
  },
  {
    scenes: /secret-/, id: "secret-tour", title: "Connect the package registry", request: "Publish the preview package.",
    response: "I need a registry token before I can publish the preview.",
  },
  {
    scenes: /question-tall/, id: "tall-question", title: "Choose the rollout", request: "Plan the rollout of the handoff.",
    response: "I have a plan for every machine. One choice is yours.",
  },
  {
    scenes: /thread-prs|queue-sheet|agents-sheet|work-sheet/, id: "sheet-tour", title: "Split the handoff into parts", request: "Split the handoff work into parts.",
    response: "The parts are ready, and three helpers checked them.",
  },
].map((thread, index) => ({
  ...thread, projectId: "lecturn", branch: `docs/${thread.id}`, minutesAgo: 5 * 24 * 60 + index * 30, settled: true,
}));
const captureThreads = () => CAPTURE_THREADS.filter((thread) => thread.scenes.test(process.env.CAPTURE_SCENES ?? ""));

function minutesBefore(now: number, minutes: number): string {
  return new Date(now - minutes * 60_000).toISOString();
}

async function runGit(workspaceRoot: string, args: ReadonlyArray<string>): Promise<void> {
  await execFile("git", [...args], {
    cwd: workspaceRoot,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Alex Rivera",
      GIT_AUTHOR_EMAIL: "alex@lumen.test",
      GIT_COMMITTER_NAME: "Alex Rivera",
      GIT_COMMITTER_EMAIL: "alex@lumen.test",
    },
  });
}

async function initializeRepository(input: {
  readonly workspaceRoot: string;
  readonly repositoryUrl: string;
  readonly commitMessage: string;
}): Promise<void> {
  await runGit(input.workspaceRoot, ["init", "-b", "main"]);
  await runGit(input.workspaceRoot, ["remote", "add", "origin", input.repositoryUrl]);
  await runGit(input.workspaceRoot, ["add", "."]);
  await runGit(input.workspaceRoot, ["commit", "-m", input.commitMessage]);
}

// Capture-only (batch-112b85): an SVG whose markers use orient="auto-start-reverse" (#32812).
const HANDOFF_MARKERS_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="120" viewBox="0 0 320 120">
  <defs><marker id="tip" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#c2622d"/></marker></defs>
  <rect width="320" height="120" fill="#1f2a44"/>
  <path d="M60 60H260" stroke="#c2622d" stroke-width="4" fill="none" marker-start="url(#tip)" marker-end="url(#tip)"/>
</svg>
`;

// Capture-only (batch-112b85): older exchanges that make "lexer-tour" a long feed. The first
// assistant message of each exchange folds under "Worked for"; one holds a nested code block (#28524).
const SHOWCASE_LONG_FEED = Array.from({ length: 9 }, (_, index) => ({
  request: `Step ${index + 1}: check the handoff on machine ${index + 1} and tell me what changed.`,
  interim:
    `Reading the handoff log for machine ${index + 1}.\n\n- The terminal buffer is kept\n- The diff is kept\n- The thread stays selected\n\nNext I compare the timings with the last run and note anything slower than a quarter second.`,
  answer:
    index % 3 === 1
      ? `Machine ${index + 1} needs one command:\n\n1. Run the check\n\n   \`\`\`bash\n   pnpm --filter mobile test\n   echo "machine ${index + 1} ok"\n   \`\`\`\n\n2. Keep the log`
      : `Machine ${index + 1} is ready. The handoff took ${120 + index * 11} ms and kept its terminal, diff and scroll position.`,
}));

async function seedLecturnWorkspace(workspaceRoot: string): Promise<void> {
  await NodeFSP.mkdir(NodePath.join(workspaceRoot, "apps/mobile/src/features/home"), {
    recursive: true,
  });
  await NodeFSP.writeFile(
    NodePath.join(workspaceRoot, "package.json"),
    `${JSON.stringify({ name: "lecturn", private: true, scripts: { test: "vp test" } }, null, 2)}\n`,
  );
  await NodeFSP.writeFile(NodePath.join(workspaceRoot, "favicon.svg"), PROJECT_FAVICONS.lecturn);
  await NodeFSP.writeFile(
    NodePath.join(workspaceRoot, "apps/mobile/src/features/home/environmentPresence.ts"),
    BASE_ENVIRONMENT_PRESENCE,
  );
  await NodeFSP.mkdir(NodePath.join(workspaceRoot, "scripts"), { recursive: true });
  await NodeFSP.writeFile(NodePath.join(workspaceRoot, "scripts/handoff_report.py"), HANDOFF_REPORT_PY);
  if (/code-jump/.test(process.env.CAPTURE_SCENES ?? "")) {
    const rows = Array.from({ length: 400 }, (_, i) => `    "machine-${String(i + 3).padStart(3, "0")}": ${100 + ((i * 37) % 150)},  # line ${i + 3}`);
    await NodeFSP.writeFile(NodePath.join(workspaceRoot, "scripts/handoff_table.py"), ["# Handoff times in ms", "HANDOFFS = {", ...rows, "}", ""].join("\n"));
  }
  await NodeFSP.mkdir(NodePath.join(workspaceRoot, "docs"), { recursive: true });
  await NodeFSP.writeFile(NodePath.join(workspaceRoot, "docs/handoff-map.png"), showcaseHandoffMapPng());
  await NodeFSP.writeFile(NodePath.join(workspaceRoot, "docs/handoff-markers.svg"), HANDOFF_MARKERS_SVG);
  await NodeFSP.writeFile(NodePath.join(workspaceRoot, "docs/handoff-budget.pdf"), showcasePdf());
  await initializeRepository({
    workspaceRoot,
    repositoryUrl: "https://github.com/nurozen/lecturn.git",
    commitMessage: "Show connected environments",
  });
  await runGit(workspaceRoot, ["checkout", "-b", "feat/remote-command-center"]);
  await NodeFSP.writeFile(
    NodePath.join(workspaceRoot, "apps/mobile/src/features/home/environmentPresence.ts"),
    UPDATED_ENVIRONMENT_PRESENCE,
  );
  await NodeFSP.writeFile(
    NodePath.join(workspaceRoot, "apps/mobile/src/features/home/RemoteHandoffCard.tsx"),
    REMOTE_HANDOFF_CARD,
  );
}

async function seedCompanionWorkspace(input: {
  readonly workspaceRoot: string;
  readonly title: string;
  readonly repositoryUrl: string;
  readonly favicon: string;
}): Promise<void> {
  await NodeFSP.mkdir(input.workspaceRoot, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(input.workspaceRoot, "favicon.svg"), input.favicon);
  await NodeFSP.writeFile(
    NodePath.join(input.workspaceRoot, "README.md"),
    `# ${input.title}\n\nSeeded by the Lecturn mobile screenshot harness.\n`,
  );
  await initializeRepository({
    workspaceRoot: input.workspaceRoot,
    repositoryUrl: input.repositoryUrl,
    commitMessage: `Seed ${input.title} workspace`,
  });
  if (input.title === "React" && /git-commit|git-branches-(?:list|kb|end)/.test(process.env.CAPTURE_SCENES ?? "")) {
    // Capture-only (batch-b2da7f): enough branches and changed files for the Git sheets to scroll.
    for (let i = 1; i <= 30; i += 1) {
      const name = String(i).padStart(2, "0");
      await runGit(input.workspaceRoot, ["branch", `feat/transition-${name}`]);
      await NodeFSP.writeFile(NodePath.join(input.workspaceRoot, `transition-${name}.md`), `# Transition ${name}\n\nThe fallback waits ${i * 5} ms.\n`);
    }
  }
}

function insertThread(
  database: NodeSqlite.DatabaseSync,
  now: number,
  input: {
    readonly id: string;
    readonly projectId: string;
    readonly title: string;
    readonly branch: string;
    readonly minutesAgo: number;
    readonly state?: "working" | "approval" | "plan";
    readonly settled?: boolean;
    readonly snoozeMinutes?: number;
    readonly workspaceRoot: string;
  },
): void {
  const turnId = `${input.id}-turn`;
  const updatedAt = minutesBefore(now, input.minutesAgo);
  const isWorking = input.state === "working";
  const snoozedUntil =
    input.snoozeMinutes === undefined
      ? null
      : new Date(now + input.snoozeMinutes * 60_000).toISOString();
  const snoozedAt =
    input.snoozeMinutes === undefined
      ? null
      : minutesBefore(now, Math.max(1, Math.floor(input.minutesAgo / 2)));
  database
    .prepare(
      `INSERT INTO projection_threads (
        thread_id, project_id, title, model_selection_json, runtime_mode, interaction_mode,
        branch, worktree_path, latest_turn_id, latest_user_message_at, pending_approval_count,
        pending_user_input_count, has_actionable_proposed_plan, created_at, updated_at,
        archived_at, deleted_at, settled_override, settled_at, snoozed_until, snoozed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, NULL, NULL, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.projectId,
      input.title,
      MODEL_SELECTION,
      "full-access",
      input.state === "plan" ? "plan" : "default",
      input.branch,
      input.workspaceRoot,
      turnId,
      minutesBefore(now, input.minutesAgo + 1),
      input.state === "approval" ? 1 : 0,
      input.state === "plan" ? 1 : 0,
      minutesBefore(now, input.minutesAgo + 120),
      updatedAt,
      input.settled ? "settled" : null,
      input.settled ? updatedAt : null,
      snoozedUntil,
      snoozedAt,
    );
  database
    .prepare(
      `INSERT INTO projection_thread_sessions (
        thread_id, status, provider_name, provider_instance_id, provider_session_id,
        provider_thread_id, runtime_mode, active_turn_id, last_error, updated_at
      ) VALUES (?, ?, 'Codex', 'codex', NULL, NULL, 'full-access', ?, NULL, ?)`,
    )
    .run(input.id, isWorking ? "running" : "ready", isWorking ? turnId : null, updatedAt);
}

// V2 still owns projection_projects; upsert project rows without deleting them with V1 thread data.
const SEEDED_V1_TABLES = [
  "projection_thread_messages",
  "projection_thread_sessions",
  "projection_threads",
] as const;

const SEEDED_PROJECTION_TABLES = [...SEEDED_V1_TABLES, "projection_projects"] as const;

const SEEDED_THREAD_COLUMNS = ["snoozed_until", "snoozed_at"] as const;

function hasSeedableSchema(dbPath: string): boolean {
  let database: NodeSqlite.DatabaseSync;
  try {
    database = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
  } catch {
    return false;
  }
  try {
    // Each migration commits on its own, so tables appear while later migrations still run.
    const migrated = database
      .prepare("SELECT MAX(migration_id) AS id FROM effect_sql_migrations")
      .get() as { id: number | null };
    if ((migrated.id ?? 0) < BUILD_MIGRATION_HEAD) return false;
    const tableCount = database
      .prepare(
        `SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name IN (${SEEDED_PROJECTION_TABLES.map(() => "?").join(", ")})`,
      )
      .get(...SEEDED_PROJECTION_TABLES) as { count: number };
    if (tableCount.count !== SEEDED_PROJECTION_TABLES.length) return false;
    if (
      !database
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'pull_request_watches'",
        )
        .get()
    )
      return false;

    const threadColumns = database.prepare("PRAGMA table_info(projection_threads)").all() as Array<{
      name: string;
    }>;
    const threadColumnNames = new Set(threadColumns.map((column) => column.name));
    return SEEDED_THREAD_COLUMNS.every((column) => threadColumnNames.has(column));
  } catch {
    return false;
  } finally {
    database.close();
  }
}

// Capture-only (batch-b2da7f): migrations commit one by one, so the tables exist before the last one ran.
async function newestMigrationId(): Promise<number> {
  const source = await NodeFSP.readFile(new URL("../apps/server/src/persistence/Migrations.ts", import.meta.url), "utf8");
  return Math.max(...[...source.matchAll(/^\s*\[(\d+), "/gm)].map((match) => Number(match[1])));
}
function migratedTo(dbPath: string, id: number): boolean {
  try {
    const database = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
    try {
      const row = database.prepare("SELECT MAX(migration_id) AS id FROM effect_sql_migrations").get() as { id: number | null };
      return (row.id ?? 0) >= id;
    } finally {
      database.close();
    }
  } catch {
    return false;
  }
}

async function waitForSeedableSchema(dbPath: string, timeoutMs = 60_000): Promise<void> {
  const newest = await newestMigrationId();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (hasSeedableSchema(dbPath) && migratedTo(dbPath, newest)) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`The environment server did not migrate ${dbPath} within ${timeoutMs}ms.`);
}

function seedDatabase(
  dbPath: string,
  workspaceRoots: ReadonlyMap<string, string>,
  projects: ReadonlyArray<(typeof SHOWCASE_PROJECTS)[number]>,
  threads: ReadonlyArray<(typeof SHOWCASE_THREADS)[number]>,
  now: number,
): void {
  // The running server writes migrations/projections concurrently; wait for its lock instead of failing SQLITE_BUSY.
  const database = new NodeSqlite.DatabaseSync(dbPath, { timeout: 30_000 });
  try {
    database.exec("BEGIN IMMEDIATE");
    for (const table of SEEDED_V1_TABLES) {
      database.exec(`DELETE FROM ${table}`);
    }
    const insertProject = database.prepare(
      `INSERT OR REPLACE INTO projection_projects (
          project_id, title, workspace_root, default_model_selection_json, scripts_json,
          created_at, updated_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
    );
    for (const [index, project] of projects.entries()) {
      const workspaceRoot = workspaceRoots.get(project.id);
      if (!workspaceRoot) throw new Error(`Missing workspace root for ${project.id}.`);
      const latestThreadMinutes = Math.min(
        ...threads
          .filter((thread) => thread.projectId === project.id)
          .map((thread) => thread.minutesAgo),
      );
      insertProject.run(
        project.id,
        project.title,
        workspaceRoot,
        MODEL_SELECTION,
        PROJECT_SCRIPTS,
        minutesBefore(now, 60 * 24 * (90 - index * 12)),
        minutesBefore(now, latestThreadMinutes),
      );
      // Capture-only (batch-b2da7f v27): the Apps tab lists a project a connected app owns.
      if (project.id === "linux" && /apps-(?:search|open|back)/.test(process.env.CAPTURE_SCENES ?? "")) {
        database.prepare("UPDATE projection_projects SET app_id = 'com.showcase.sample', app_workspace_root = ? WHERE project_id = 'linux'").run(workspaceRoot);
      }
    }

    for (const thread of threads) {
      const workspaceRoot = workspaceRoots.get(thread.projectId);
      if (!workspaceRoot) throw new Error(`Missing workspace root for ${thread.projectId}.`);
      insertThread(database, now, {
        ...thread,
        ...("state" in thread ? { state: thread.state } : {}),
        workspaceRoot,
      });
    }

    const insertMessage = database.prepare(
      `INSERT INTO projection_thread_messages (
        message_id, thread_id, turn_id, role, text, is_streaming, attachments_json,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    );
    const zipAttachments = JSON.stringify([
      {
        type: "file",
        id: SHOWCASE_ZIP_ATTACHMENT_ID,
        name: SHOWCASE_ZIP_NAME,
        mimeType: "application/zip",
        sizeBytes: showcaseZipArchive().length,
      },
    ]);
    for (const thread of threads) {
      const turnId = `${thread.id}-turn`;
      const longFeed = thread.id === "lexer-tour";
      if (longFeed) {
        // The thread's own exchange moves to the top; its last message keeps the fixture time.
        for (const [index, turn] of SHOWCASE_LONG_FEED.entries()) {
          const end = thread.minutesAgo + (SHOWCASE_LONG_FEED.length - 1 - index) * 20;
          for (const [suffix, role, text, offset] of [
            ["request", "user", turn.request, 5],
            ["interim", "assistant", turn.interim, 3],
            ["answer", "assistant", turn.answer, 0],
          ] as const) {
            const at = minutesBefore(now, end + offset);
            insertMessage.run(`${thread.id}-${index}-${suffix}`, thread.id, `${turnId}-${index}`, role, text, null, at, at);
          }
        }
      }
      const shift = longFeed ? 24 * 60 : 0;
      const requestTime = minutesBefore(now, thread.minutesAgo + 5 + shift);
      insertMessage.run(
        `${thread.id}-request`,
        thread.id,
        turnId,
        "user",
        thread.request,
        thread.id === SHOWCASE_THREAD_ID ? zipAttachments : null,
        requestTime,
        requestTime,
      );
      if (thread.response !== null) {
        const responseTime = minutesBefore(now, thread.minutesAgo + shift);
        insertMessage.run(
          `${thread.id}-answer`,
          thread.id,
          turnId,
          "assistant",
          thread.response,
          null,
          responseTime,
          responseTime,
        );
      }
    }

    if (threads.some((thread) => String(thread.id) === "sheet-tour")) {
      // Capture-only (batch-b2da7f): a host that does not exist, so the server never asks GitHub.
      const link = database.prepare(
        "INSERT OR REPLACE INTO projection_thread_pull_requests (thread_id, host, repository, number, url, source, linked_at, snapshot_json, stack_json) VALUES ('sheet-tour', 'git.example.test', 'moonbase/lecturn', ?, ?, 'manual', ?, NULL, NULL)",
      );
      for (let i = 0; i < 14; i += 1) link.run(101 + i, `https://git.example.test/moonbase/lecturn/pull/${101 + i}`, minutesBefore(now, 7_000 + i));
    }

    if (projects.some((project) => project.id === SHOWCASE_PROJECT_ID)) {
      // A paused watch keeps the synthetic observation local: the host must
      // never contact GitHub or perform a PR action for a marketing fixture.
      const observedAt = minutesBefore(now, 1);
      const watch = {
        id: SHOWCASE_WATCH_ID,
        reference: { projectId: SHOWCASE_PROJECT_ID, repository: "moonbase/lecturn", number: 42 },
        revision: 1,
        binding: JSON.stringify([
          SHOWCASE_PROJECT_ID,
          workspaceRoots.get(SHOWCASE_PROJECT_ID),
          null,
          null,
          workspaceRoots.get(SHOWCASE_PROJECT_ID),
          "github.com/moonbase/lecturn",
        ]),
        watching: false,
        threadIds: [SHOWCASE_THREAD_ID],
        managerThreadId: SHOWCASE_THREAD_ID,
        managerStatus: "idle",
        observation: {
          provider: "github",
          title: "Make remote handoffs feel instant",
          url: "https://github.com/moonbase/lecturn/pull/42",
          state: "open",
          headRevision: "a".repeat(40),
          baseBranch: "main",
          reviewDecision: "APPROVED",
          checks: [
            { name: "Typecheck", status: "success", description: "All workspaces", url: null },
            { name: "Mobile native", status: "success", description: "iOS and Android", url: null },
            { name: "Server tests", status: "success", description: "612 passed", url: null },
            {
              name: "Release smoke",
              status: "pending",
              description: "Packaging preview",
              url: null,
            },
          ],
          checksState: "pending",
          requiredChecks: "pending",
          checksRevision: "a".repeat(40),
          mergeable: true,
          autoMergeEnabled: false,
          supportsAutoMerge: false,
          supportsRevisionMerge: false,
          observedAt,
        },
        authorization: null,
        lastAttemptAt: null,
        error: null,
        createdAt: observedAt,
        updatedAt: observedAt,
      };
      database
        .prepare(
          "INSERT OR REPLACE INTO pull_request_watches (id, project_id, state_json) VALUES (?, ?, ?)",
        )
        .run(
          SHOWCASE_WATCH_ID,
          SHOWCASE_PROJECT_ID,
          JSON.stringify({ watch, revokePending: false }),
        );
    }
    database.exec("COMMIT");
  } catch (error) {
    // Failed BEGIN or automatic rollback leaves no transaction; preserve the original error if rollback fails.
    try {
      database.exec("ROLLBACK");
    } catch {}
    throw error;
  } finally {
    database.close();
  }
}

export async function seedShowcaseEnvironment(input: {
  readonly baseDir: string;
  readonly projectIds?: ReadonlyArray<string>;
  readonly now?: number;
}): Promise<{ readonly dbPath: string; readonly workspaceRoot: string }> {
  const now = input.now ?? Date.now();
  const selectedProjectIds = new Set(
    input.projectIds ?? SHOWCASE_PROJECTS.map((project) => project.id),
  );
  const projects = SHOWCASE_PROJECTS.filter((project) => selectedProjectIds.has(project.id));
  if (projects.length === 0) throw new Error("At least one showcase project must be selected.");
  const threads = [...SHOWCASE_THREADS, ...(captureThreads() as never as ReadonlyArray<(typeof SHOWCASE_THREADS)[number]>)].filter(
    (thread) => selectedProjectIds.has(thread.projectId),
  );
  const workspaceBase = NodePath.join(input.baseDir, "workspace");
  const workspaceRoots = new Map(
    projects.map(
      (project) => [project.id, NodePath.join(workspaceBase, project.directory)] as const,
    ),
  );
  const primaryProject =
    projects.find((project) => project.id === SHOWCASE_PROJECT_ID) ?? projects[0];
  if (!primaryProject) throw new Error("The primary showcase workspace is not configured.");
  const workspaceRoot = workspaceRoots.get(primaryProject.id);
  if (!workspaceRoot) throw new Error("The primary showcase workspace is not configured.");
  const dbPath = NodePath.join(input.baseDir, "userdata", "statev2.sqlite");
  if (primaryProject.id === SHOWCASE_PROJECT_ID) {
    await seedLecturnWorkspace(workspaceRoot);
    const attachmentsDirectory = NodePath.join(input.baseDir, "userdata", "attachments");
    await NodeFSP.mkdir(attachmentsDirectory, { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(attachmentsDirectory, `${SHOWCASE_ZIP_ATTACHMENT_ID}.zip`),
      showcaseZipArchive(),
    );
  }
  await Promise.all(
    projects
      .filter((project) => project.id !== SHOWCASE_PROJECT_ID)
      .map(async (project) => {
        const projectWorkspaceRoot = workspaceRoots.get(project.id);
        if (!projectWorkspaceRoot) throw new Error(`Missing workspace root for ${project.id}.`);
        if (project.id === "linux") {
          // Capture-only (batch-7c1d58): enough files for the Files sheet to scroll (#33223).
          await NodeFSP.mkdir(projectWorkspaceRoot, { recursive: true });
          for (let i = 1; i <= 45; i += 1) {
            const name = `boot-log-${String(i).padStart(2, "0")}.md`;
            await NodeFSP.writeFile(NodePath.join(projectWorkspaceRoot, name), `# Boot log ${i}\n\nThe penguin waited ${i * 7} ms.\n`);
          }
        }
        await seedCompanionWorkspace({
          workspaceRoot: projectWorkspaceRoot,
          title: project.title,
          repositoryUrl: project.repositoryUrl,
          favicon: project.favicon,
        });
      }),
  );
  // Listening precedes migration completion; wait for the schema before reseeding.
  await waitForSeedableSchema(dbPath);
  seedDatabase(dbPath, workspaceRoots, projects, threads, now);
  // Capture-only (batch-112b85): a custom model gives the uninstalled Codex a catalog, so model chips resolve (#31207).
  const settingsPath = NodePath.join(input.baseDir, "userdata", "settings.json");
  const settings = JSON.parse(await NodeFSP.readFile(settingsPath, "utf8").catch(() => "{}")) as Record<string, unknown>;
  await NodeFSP.writeFile(
    settingsPath,
    JSON.stringify({
      ...settings,
      // Capture-only (batch-7c1d58): "New Stave space" / "saga" need the setting and a binary that runs.
      ...(selectedProjectIds.has("linux") ? { stave: { enabled: true } } : {}),
      // Capture-only (batch-d4000a): the Squire home is a thread of Kernel Cabin.
      ...(selectedProjectIds.has("linux") && /squire-/.test(process.env.CAPTURE_SCENES ?? "") ? { squire: { enabled: true } } : {}),
      ...(selectedProjectIds.has(SHOWCASE_PROJECT_ID) && /device-approval/.test(process.env.CAPTURE_SCENES ?? "") ? { requireConnectDeviceApproval: true } : {}),
      providerInstances: {
        ...(settings.providerInstances as Record<string, unknown> | undefined),
        codex: { driver: "codex", enabled: true, config: { customModels: ["gpt-5.4"] } },
        claudeAgent: { driver: "claudeAgent", enabled: true, config: { customModels: ["claude-opus-5-5"] } },
        githubCopilot: { driver: "githubCopilot", enabled: true, config: { customModels: ["gpt-5.4"] } },
      },
    }),
  );

  const terminalDirectory = NodePath.join(input.baseDir, "userdata", "logs", "terminals");
  if (selectedProjectIds.has(SHOWCASE_PROJECT_ID)) {
    const safeThreadId = Buffer.from(SHOWCASE_THREAD_ID).toString("base64url");
    await NodeFSP.mkdir(terminalDirectory, { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(terminalDirectory, `terminal_${safeThreadId}.log`),
      SHOWCASE_TERMINAL_BUFFER,
    );
    if (/terminal-long/.test(process.env.CAPTURE_SCENES ?? "")) {
      // Capture-only (batch-e41a7c): 4,500 numbered lines, under the server's 5,000 line limit.
      const lines = Array.from({ length: 4_500 }, (_, i) => `\u001b[32m${String(i + 1).padStart(4, "0")}\u001b[0m handoff check on machine ${(i % 7) + 1}: terminal kept`);
      await NodeFSP.writeFile(
        NodePath.join(terminalDirectory, `terminal_${Buffer.from("pocket-command-center").toString("base64url")}.log`),
        [...lines, SHOWCASE_TERMINAL_PROMPT].join("\r\n"),
      );
    }
  }
  return { dbPath, workspaceRoot };
}
