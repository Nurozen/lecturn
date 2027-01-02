// Capture-only (not for merge): made-up threads with pinned approvals, in the rows the server itself stores.
// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalDate:off - Host-side fixture.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

const REQUEST =
  "Go through the user guide and the developer guide, repair what is out of date, and tell me what you changed.";
const ANSWER =
  "I went through both guides. These pages changed:\n\n- **Getting started** now names the current setup command\n- **Settings** lists the two options that were missing\n- **Shortcuts** has one table instead of three\n\nSome checks still run beside this chat. You can go on with the next question in the meantime, and I will add the results to the summary when they are in.";

const thread = (id: string, title: string, minutesAgo: number) => ({
  id,
  projectId: "lecturn" as const,
  title,
  branch: "docs/guides",
  minutesAgo,
  request: REQUEST,
  response: ANSWER,
});

/** One thread for each picture, so no picture uses up the state of another one. */
export const D2_THREADS = [
  thread("d2-long", "Guide links", 4),
  thread("d2-plain", "Publish the guide", 5),
  thread("d2-typing", "Guide wording", 6),
  thread("d2-german", "Guide translation", 7),
  thread("d2-three", "Guide checks", 8),
  thread("d2-own", "Guide build", 9),
  thread("d2-large", "Guide text size", 10),
  thread("d2-question", "Guide cover", 11),
  thread("d2-stack", "Guide release", 12),
  thread("d2-stack-child", "Guide images", 13),
  thread("d2-fold", "Guide index", 14),
  thread("d2-next", "Guide colors", 15),
  thread("d2-wide", "Guide tables", 16),
] as const;

export const LONG_COMMAND = [
  "node scripts/check-links.mjs \\",
  "  docs/user/getting-started.md \\",
  "  docs/user/settings.md \\",
  "  docs/user/shortcuts.md \\",
  "  docs/user/projects.md \\",
  "  docs/user/devices.md \\",
  "  docs/dev/setup.md \\",
  "  docs/dev/testing.md \\",
  "  docs/dev/releases.md \\",
  "  docs/dev/translations.md \\",
  "  --follow-redirects \\",
  "  --report build/links.txt",
].join("\n");
export const LONG_AGENT = "Check every link in the user guide and the developer guide";

type Payload = Record<string, unknown>;
type Ask = { readonly command: string; readonly agentName?: string; readonly own?: boolean };
type Question = {
  readonly id: string;
  readonly header: string;
  readonly question: string;
  readonly options: ReadonlyArray<{ readonly label: string; readonly description: string }>;
  readonly multiSelect: boolean;
};
type State = {
  /** The turn that goes on: absent for a thread whose last turn has ended. */
  readonly turn?: "running" | "waiting";
  readonly asks?: ReadonlyArray<Ask>;
  readonly questions?: ReadonlyArray<ReadonlyArray<Question>>;
  readonly queued?: string;
};

const PINNED_A: Ask = { command: "git push origin update-docs", agentName: "Update the docs" };
const PINNED_B: Ask = { command: "pnpm test --filter docs", agentName: "Run the tests" };
const PINNED_C: Ask = { command: "pnpm lint" };
const LONG: Ask = { command: LONG_COMMAND, agentName: LONG_AGENT };
const LENGTH: Question = {
  id: "length",
  header: "Length",
  question: "How long should the summary be?",
  options: [
    { label: "Short", description: "Five lines at the top" },
    { label: "Detailed", description: "One paragraph for each page" },
  ],
  multiSelect: false,
};
const COVER: Question = {
  id: "cover",
  header: "Cover",
  question: "Which cover should the guide get?",
  options: [
    { label: "Plain", description: "The title on white" },
    { label: "Picture", description: "The title over a photo" },
  ],
  multiSelect: false,
};
const COLOR: Question = {
  id: "color",
  header: "Color",
  question: "Which color should the headings have?",
  options: [
    { label: "Blue", description: "As on the website" },
    { label: "Green", description: "As in the old guide" },
  ],
  multiSelect: false,
};

const STATES: Readonly<Record<string, State>> = {
  "d2-long": { turn: "running", asks: [LONG] },
  "d2-plain": { asks: [PINNED_A] },
  "d2-typing": { asks: [PINNED_A] },
  "d2-german": { asks: [LONG] },
  "d2-three": { asks: [PINNED_A, PINNED_B, PINNED_C] },
  "d2-own": { turn: "waiting", asks: [PINNED_A, { command: "mkdir build-output", own: true }] },
  "d2-large": { asks: [PINNED_A, PINNED_B] },
  "d2-question": { turn: "waiting", asks: [PINNED_A], questions: [[LENGTH, COVER]] },
  "d2-stack": {
    turn: "running",
    asks: [PINNED_A],
    queued: "Then send me the list of changed pages.",
  },
  "d2-stack-child": { turn: "waiting", asks: [{ command: "pnpm images:resize", own: true }] },
  "d2-fold": { asks: [PINNED_A] },
  "d2-next": { turn: "waiting", questions: [[LENGTH], [COLOR]] },
  "d2-wide": { asks: [LONG] },
};
const PENDING = Object.values(STATES).reduce(
  (sum, state) => sum + (state.asks?.length ?? 0) + (state.questions?.length ?? 0),
  0,
);

const DRIVER = "claudeAgent";
const SELECTION = { instanceId: DRIVER, model: "claude-opus-5-5" };

const open = (baseDir: string) =>
  new NodeSqlite.DatabaseSync(NodePath.join(baseDir, "userdata", "statev2.sqlite"), {
    timeout: 30_000,
  });

/** Before the first start: no agent program of this machine may run for made-up threads. */
export async function writeD2Settings(baseDir: string): Promise<void> {
  const nothing = (driver: string) => ({
    driver,
    config: { binaryPath: `/nonexistent/${driver}` },
  });
  const drivers = ["claudeAgent", "codex"];
  const off = [
    "cursor",
    "grok",
    "githubCopilot",
    "fx",
    "opencode",
    "antigravity",
    "kiro",
    "pi",
    "muse",
  ];
  await NodeFSP.mkdir(NodePath.join(baseDir, "userdata"), { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(baseDir, "userdata", "settings.json"),
    JSON.stringify({
      enableProviderUpdateChecks: false,
      keepAwakeWhileAgentsWork: false,
      idleCompaction: "off",
      providerInstances: Object.fromEntries([
        ...drivers.map((driver) => [driver, { ...nothing(driver), enabled: true }]),
        ...off.map((driver) => [driver, { ...nothing(driver), enabled: false }]),
      ]),
    }),
  );
}

/** The server takes over the fixture's threads after it began to listen. */
export async function waitForD2Import(baseDir: string, limitMs = 180_000): Promise<void> {
  const database = open(baseDir);
  const end = Date.now() + limitMs;
  try {
    for (;;) {
      const { count } = database
        .prepare(
          "SELECT COUNT(DISTINCT thread_id) AS count FROM orchestration_v2_projection_turn_items WHERE thread_id LIKE 'd2-%' AND type = 'assistant_message'",
        )
        .get() as { count: number };
      if (count === D2_THREADS.length) return;
      if (Date.now() > end) throw new Error(`${count} of ${D2_THREADS.length} threads imported`);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  } finally {
    database.close();
  }
}

/** While the server is down, which reads its thread list at the start: the agent and the child's place. */
export function prepareD2Threads(baseDir: string): void {
  const database = open(baseDir);
  try {
    for (const { id } of D2_THREADS) {
      const changed = database
        .prepare(
          "UPDATE orchestration_v2_projection_threads SET default_provider = ?, payload_json = json_set(payload_json, '$.providerInstanceId', ?, '$.modelSelection', json(?)) WHERE thread_id = ?",
        )
        .run(DRIVER, DRIVER, JSON.stringify(SELECTION), id).changes;
      if (Number(changed) !== 1) throw new Error(`the thread ${id} was not imported`);
    }
    const lineage = {
      parentThreadId: "d2-stack",
      relationshipToParent: "subagent",
      rootThreadId: "d2-stack",
    };
    database
      .prepare(
        "UPDATE orchestration_v2_projection_threads SET payload_json = json_set(payload_json, '$.lineage', json(?)) WHERE thread_id = 'd2-stack-child'",
      )
      .run(JSON.stringify(lineage));
  } finally {
    database.close();
  }
}

/** Keeps the columns this schema has, as the payload holds the whole record. */
function put(
  database: NodeSqlite.DatabaseSync,
  name: string,
  record: Record<string, string | number | null>,
): void {
  const row: Record<string, string | number | null> =
    record.provider === undefined
      ? record
      : { ...record, driver: record.provider, provider_instance_id: record.provider };
  const table = `orchestration_v2_${name}`;
  const known = new Set(
    (database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(
      (column) => column.name,
    ),
  );
  const names = Object.keys(row).filter((column) => known.has(column));
  database
    .prepare(
      `INSERT OR REPLACE INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
    )
    .run(...names.map((column) => row[column] ?? null));
}

function seedThread(
  database: NodeSqlite.DatabaseSync,
  threadId: string,
  state: State,
  capabilities: unknown,
  now: number,
): void {
  const rows = (
    database
      .prepare(
        "SELECT payload_json FROM orchestration_v2_projection_turn_items WHERE thread_id = ? ORDER BY ordinal",
      )
      .all(threadId) as Array<{ payload_json: string }>
  ).map((row) => JSON.parse(row.payload_json) as Payload);
  const asked = rows.find((item) => item.type === "user_message");
  const answered = rows.findLast((item) => item.type === "assistant_message");
  if (asked === undefined || answered === undefined) {
    throw new Error(`the messages of ${threadId} were not imported`);
  }
  const at = (secondsAgo: number) => new Date(now - secondsAgo * 1_000).toISOString();
  const {
    messageId: _message,
    text: _text,
    streaming: _streaming,
    context: _context,
    ...base
  } = answered;
  let ordinal = Number(answered.ordinal);

  const putItem = (item: Payload) => {
    const status = String(item.status);
    put(database, "projection_turn_items", {
      turn_item_id: String(item.id),
      thread_id: threadId,
      run_id: (item.runId as string | null) ?? null,
      node_id: (item.nodeId as string | null) ?? null,
      ordinal: Number(item.ordinal),
      type: String(item.type),
      status,
      updated_at: String(item.updatedAt),
      payload_json: JSON.stringify(item),
    });
    put(database, "turn_item_positions", {
      thread_id: threadId,
      turn_item_id: String(item.id),
      ordinal: Number(item.ordinal),
    });
  };
  const putRun = (run: Payload) => {
    const payload: Payload = {
      threadId,
      providerInstanceId: DRIVER,
      modelSelection: SELECTION,
      providerThreadId: null,
      rootNodeId: null,
      activeAttemptId: null,
      startedAt: null,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
      ...run,
    };
    put(database, "projection_runs", {
      run_id: String(run.id),
      thread_id: threadId,
      ordinal: Number(run.ordinal),
      provider: DRIVER,
      provider_thread_id: (payload.providerThreadId as string | null) ?? null,
      status: String(run.status),
      requested_at: String(run.requestedAt),
      completed_at: (payload.completedAt as string | null) ?? null,
      payload_json: JSON.stringify(payload),
    });
  };
  const putMessage = (id: string, runId: string, text: string, secondsAgo: number) =>
    put(database, "projection_messages", {
      message_id: id,
      thread_id: threadId,
      run_id: runId,
      node_id: null,
      role: "user",
      streaming: 0,
      created_at: at(secondsAgo),
      updated_at: at(secondsAgo),
      payload_json: JSON.stringify({
        createdBy: "user",
        creationSource: "mobile",
        id,
        threadId,
        runId,
        nodeId: null,
        role: "user",
        text,
        attachments: [],
        streaming: false,
        createdAt: at(secondsAgo),
        updatedAt: at(secondsAgo),
      }),
    });

  const firstRun = `${threadId}-run-1`;
  putRun({
    id: firstRun,
    ordinal: 1,
    status: "completed",
    userMessageId: String(asked.messageId),
    requestedAt: String(asked.updatedAt),
    startedAt: String(asked.updatedAt),
    completedAt: String(answered.updatedAt),
  });
  for (const item of rows) putItem({ ...item, runId: firstRun });
  database
    .prepare(
      "UPDATE orchestration_v2_projection_messages SET run_id = ?, payload_json = json_set(payload_json, '$.runId', ?) WHERE thread_id = ?",
    )
    .run(firstRun, firstRun, threadId);

  const sessionId = `${threadId}-session`;
  put(database, "projection_provider_sessions", {
    provider_session_id: sessionId,
    thread_id: threadId,
    provider: DRIVER,
    status: state.turn === undefined ? "ready" : "running",
    model: SELECTION.model,
    updated_at: at(60),
    payload_json: JSON.stringify({
      id: sessionId,
      driver: DRIVER,
      providerInstanceId: DRIVER,
      status: state.turn === undefined ? "ready" : "running",
      cwd: "/workspace/lecturn",
      model: SELECTION.model,
      capabilities,
      extensionStatuses: [],
      createdAt: at(600),
      updatedAt: at(60),
      lastError: null,
    }),
  });

  put(database, "projection_provider_session_bindings", {
    provider_session_id: sessionId,
    thread_id: threadId,
  });

  let runId = firstRun;
  let turnId: string | null = null;
  if (state.turn !== undefined) {
    runId = `${threadId}-run-2`;
    turnId = `${runId}-turn`;
    const [attemptId, rootNodeId, providerThreadId] = [
      `${runId}-attempt`,
      `${runId}-root`,
      `${threadId}-provider-thread`,
    ];
    put(database, "projection_provider_threads", {
      provider_thread_id: providerThreadId,
      thread_id: threadId,
      owner_node_id: null,
      provider: DRIVER,
      provider_session_id: sessionId,
      status: "active",
      first_run_ordinal: 2,
      last_run_ordinal: 2,
      updated_at: at(94),
      payload_json: JSON.stringify({
        id: providerThreadId,
        driver: DRIVER,
        providerInstanceId: DRIVER,
        providerSessionId: sessionId,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "active",
        firstRunOrdinal: 2,
        lastRunOrdinal: 2,
        handoffIds: [],
        forkedFrom: null,
        createdAt: at(94),
        updatedAt: at(94),
      }),
    });
    put(database, "projection_run_attempts", {
      attempt_id: attemptId,
      thread_id: threadId,
      run_id: runId,
      attempt_ordinal: 1,
      root_node_id: rootNodeId,
      provider: DRIVER,
      provider_thread_id: providerThreadId,
      provider_turn_id: turnId,
      status: "running",
      payload_json: JSON.stringify({
        id: attemptId,
        runId,
        attemptOrdinal: 1,
        rootNodeId,
        providerInstanceId: DRIVER,
        providerThreadId,
        providerTurnId: turnId,
        reason: "initial",
        status: "running",
        startedAt: at(94),
        completedAt: null,
      }),
    });
    put(database, "projection_provider_turns", {
      provider_turn_id: turnId,
      thread_id: threadId,
      provider_thread_id: providerThreadId,
      node_id: rootNodeId,
      run_attempt_id: attemptId,
      ordinal: 1,
      status: "running",
      started_at: at(94),
      completed_at: null,
      payload_json: JSON.stringify({
        id: turnId,
        providerThreadId,
        nodeId: rootNodeId,
        runAttemptId: attemptId,
        nativeTurnRef: null,
        ordinal: 1,
        status: "running",
        startedAt: at(94),
        completedAt: null,
      }),
    });
    const messageId = `${runId}-message`;
    const text = "Good. Now do the same for the release notes.";
    putMessage(messageId, runId, text, 95);
    putRun({
      id: runId,
      ordinal: 2,
      status: state.turn,
      userMessageId: messageId,
      providerThreadId: `${threadId}-provider-thread`,
      rootNodeId: `${runId}-root`,
      activeAttemptId: `${runId}-attempt`,
      requestedAt: at(95),
      startedAt: at(94),
    });
    ordinal += 1;
    putItem({
      ...asked,
      id: `${messageId}-item`,
      messageId,
      runId,
      ordinal,
      text,
      attachments: [],
      startedAt: at(95),
      completedAt: at(95),
      updatedAt: at(95),
    });
    ordinal += 1;
    putItem({
      ...answered,
      id: `${runId}-answer-item`,
      messageId: `${runId}-answer`,
      runId,
      providerTurnId: turnId,
      ordinal,
      text: "I am reading the release notes of the last three versions first.",
      startedAt: at(90),
      completedAt: at(88),
      updatedAt: at(88),
    });
  }

  let request = 0;
  const putRequest = (kind: string, seconds: number, extra: Payload, item: Payload) => {
    request += 1;
    ordinal += 1;
    const id = `${threadId}-request-${request}`;
    const created = at(seconds - request);
    const payload = {
      id,
      nodeId: `${id}-node`,
      // A background agent asks outside of this turn.
      providerTurnId: extra.background === undefined ? turnId : null,
      nativeRequestRef: { driver: DRIVER, nativeId: `${id}-native`, strength: "strong" },
      kind,
      status: "pending",
      createdAt: created,
      resolvedAt: null,
      ...extra,
    };
    put(database, "projection_runtime_requests", {
      runtime_request_id: id,
      thread_id: threadId,
      node_id: payload.nodeId,
      provider_turn_id: payload.providerTurnId,
      kind,
      status: "pending",
      created_at: created,
      resolved_at: null,
      payload_json: JSON.stringify(payload),
    });
    putItem({
      ...base,
      id: `${id}-item`,
      runId,
      nodeId: payload.nodeId,
      nativeItemRef: payload.nativeRequestRef,
      ordinal,
      status: "waiting",
      title: null,
      startedAt: created,
      completedAt: null,
      updatedAt: created,
      requestId: id,
      ...item,
    });
  };
  const live = { type: "live", providerSessionId: sessionId };
  for (const ask of state.asks ?? []) {
    putRequest(
      "command",
      80,
      ask.own === true
        ? { responseCapability: { ...live, supportsFeedback: true } }
        : {
            responseCapability: live,
            background: ask.agentName === undefined ? {} : { agentName: ask.agentName },
          },
      { type: "approval_request", requestKind: "command", prompt: ask.command },
    );
  }
  for (const questions of state.questions ?? []) {
    putRequest(
      "user_input",
      60,
      { responseCapability: live },
      { type: "user_input_request", questions },
    );
  }

  if (state.queued !== undefined) {
    const id = `${threadId}-run-3`;
    putMessage(`${id}-message`, id, state.queued, 30);
    putRun({
      id,
      ordinal: 3,
      status: "queued",
      queuePosition: 1,
      userMessageId: `${id}-message`,
      requestedAt: at(30),
    });
  }
}

const pendingD2Requests = (database: NodeSqlite.DatabaseSync) =>
  Number(
    (
      database
        .prepare(
          "SELECT COUNT(*) AS count FROM orchestration_v2_projection_runtime_requests WHERE thread_id LIKE 'd2-%' AND status = 'pending'",
        )
        .get() as { count: number }
    ).count,
  );
const openD2Runs = (database: NodeSqlite.DatabaseSync) =>
  (
    database
      .prepare(
        "SELECT run_id || ' ' || status AS run FROM orchestration_v2_projection_runs WHERE thread_id LIKE 'd2-%' AND status <> 'completed' ORDER BY run_id",
      )
      .all() as Array<{ run: string }>
  ).map((row) => row.run);

/**
 * After the last start of the server, whose recovery ends every open turn and request it finds.
 * Waits for that recovery, writes the rows, and reads them again later. Returns what it found.
 */
export async function seedD2Requests(baseDir: string, settleMs = 15_000): Promise<string> {
  const { ClaudeProviderCapabilitiesV2: capabilities } = (await import(
    new URL("../apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts", import.meta.url).href
  )) as { ClaudeProviderCapabilitiesV2: unknown };
  await new Promise((resolve) => setTimeout(resolve, settleMs));
  const database = open(baseDir);
  try {
    database.exec("BEGIN IMMEDIATE");
    try {
      const now = Date.now();
      for (const { id } of D2_THREADS) {
        seedThread(database, id, STATES[id] ?? {}, capabilities, now);
      }
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    const runs = openD2Runs(database);
    await new Promise((resolve) => setTimeout(resolve, settleMs));
    const pending = pendingD2Requests(database);
    const later = openD2Runs(database);
    const report = `${pending} of ${PENDING} requests pending, open turns: ${later.join(", ")}`;
    if (pending !== PENDING || later.join() !== runs.join()) {
      throw new Error(
        `the server changed the made-up rows: ${report}; written: ${runs.join(", ")}`,
      );
    }
    return report;
  } finally {
    database.close();
  }
}
