import { EnvironmentId, ThreadId, TurnItemId } from "@lecturn/contracts";
import { LECTURN_MCP_APP_SERVER } from "@lecturn/shared/toolOutput";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { injectMcpAppDocumentBootstrap } from "@lecturn/shared/mcpApp";

import "~/index.css";
import showcaseTemplate from "../../../../server/src/squire/showcase/template.html?raw";

// The app asks for full screen from its button. It also focuses its own frame
// and asks on load, right after it is told it left full screen, and whenever
// it loses focus while inline. It reports each answer to the page with a
// message the host ignores.
const APP_HTML =
  injectMcpAppDocumentBootstrap(`<!doctype html><button>Open full screen</button><script>
let nextId = 0;
const pending = new Map();
const request = (method, params) =>
  new Promise((resolve) => {
    nextId += 1;
    pending.set(nextId, resolve);
    parent.postMessage({ jsonrpc: "2.0", id: nextId, method, params }, "*");
  });
let mode = "inline";
const askFullscreen = async (source) => {
  const answer = await request("ui/request-display-mode", { mode: "fullscreen" });
  mode = answer.mode;
  parent.postMessage({ probe: source + ":" + answer.mode }, "*");
};
const button = document.querySelector("button");
button.onclick = () => askFullscreen("tap");
const refocusAndAsk = (source) => {
  button.focus();
  void askFullscreen(source);
};
addEventListener("message", ({ data }) => {
  if (data === "retry") return refocusAndAsk("retry");
  if (pending.has(data.id)) {
    pending.get(data.id)(data.result);
    pending.delete(data.id);
    return;
  }
  if (data.method !== "ui/notifications/host-context-changed") return;
  const left = mode === "fullscreen" && data.params.displayMode === "inline";
  mode = data.params.displayMode ?? mode;
  if (left) refocusAndAsk("exit");
});
// Focus can only be taken back once the browser has finished moving it away.
addEventListener("blur", () => {
  if (mode === "inline") setTimeout(() => refocusAndAsk("blur"));
});
void request("ui/initialize", { protocolVersion: "2026-01-26", appCapabilities: {} }).then(() => {
  parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} }, "*");
  refocusAndAsk("load");
});
</script>`);

// The Squire showcase as published: the shipped template with one data block filled.
const SHOWCASE_HTML = injectMcpAppDocumentBootstrap(
  showcaseTemplate.replace(
    "{{SQUIRE_SHOWCASE_DATA}}",
    JSON.stringify({
      templateVersion: 7,
      generatedAt: "2026-11-01T12:00:00.000Z",
      lead: { name: "Mira", still: null },
      counts: {
        needsDecision: 1,
        steers: 0,
        openQuestions: 0,
        overlaps: 1,
        proposals: 0,
        threadsWatched: 2,
      },
      threads: [
        { id: "t1", title: "Billing retries", project: "api", pr: null },
        { id: "t2", title: "Ledger export", project: "api", pr: null },
      ],
      files: [
        {
          key: "p:src/ledger.ts",
          path: "src/ledger.ts",
          project: "api",
          threads: ["t1", "t2"],
          shared: true,
        },
      ],
      edges: [],
      items: [
        {
          id: "card:1",
          kind: "overlap",
          title: "Both threads edit src/ledger.ts",
          outcome: null,
          why: null,
          thread: null,
          squire: "Lead",
          owner: "Lead",
          link: null,
          actions: [],
        },
      ],
    }),
  ),
);
// Asks to close twice when told to, and answers only the first teardown, so
// the second one is left to finish on the host's timeout.
const CLOSING_APP_HTML = injectMcpAppDocumentBootstrap(`<script>
let answered = false;
addEventListener("message", (event) => {
  const message = event.data;
  if (message === "close") {
    parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/request-teardown" }, "*");
    parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/request-teardown" }, "*");
  } else if (message?.method === "ui/resource-teardown" && !answered) {
    answered = true;
    parent.postMessage({ jsonrpc: "2.0", id: message.id, result: {} }, "*");
  }
});
parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized" }, "*");
</script>`);

const sizeChanged = (height: number) =>
  `parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: ${height} } }, "*");`;
// What the app's frame shows after the app follows a link: another page in the same window.
// Its nested frame keeps `load`, which stops the app, from firing before its message arrives.
const REPLACEMENT_URL = `data:text/html,${encodeURIComponent(`<script>${sizeChanged(777)}</script><iframe srcdoc="x"></iframe>`)}`;
// Served as the server serves an app: the document bootstrap is its first script.
const NAVIGATING_APP_HTML = injectMcpAppDocumentBootstrap(`<script>
addEventListener("message", (event) => {
  if (event.data === "leave") location.href = ${JSON.stringify(REPLACEMENT_URL)};
  else if (event.data?.id === "init") ${sizeChanged(321)}
});
parent.postMessage({ jsonrpc: "2.0", id: "init", method: "ui/initialize", params: {} }, "*");
</script>`);

// What an app asks its host for: a resource, a tool call and a model-context update.
const HOST_REQUESTS = `
const ask = (id, method, params) => parent.postMessage({ jsonrpc: "2.0", id, method, params }, "*");
ask("init", "ui/initialize", {});
ask(1, "resources/read", { uri: "ui://demo/other" });
ask(2, "tools/call", { name: "list", arguments: {} });
ask(3, "ui/update-model-context", { content: [{ type: "text", text: "note" }] });
${sizeChanged(777)}`;
const REQUESTING_URL = `data:text/html,${encodeURIComponent(`<script>${HOST_REQUESTS}</script><iframe srcdoc="x"></iframe>`)}`;

const asset = vi.hoisted(() => ({ html: "" }));
const commands = vi.hoisted(() => ({ labels: [] as Array<string> }));
const serve = (html: string) => {
  asset.html = html;
  commands.labels = [];
};

vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: { readonly label: string }) => async () => {
    commands.labels.push(command.label);
    return {
      _tag: "Success",
      value: { callable: true, readOnly: true, content: [], contents: [] },
    };
  }) as never,
}));

vi.mock(import("../../assets/longLivedAssetUrls"), async (original) => ({
  ...(await original()),
  useLongLivedAssetUrl: (() => ({
    _tag: "Success",
    // The frame adds a query to this address, which in a `data:` page is text at its end: the
    // open comment takes it in, or the app grows by a line when its last bytes are parsed.
    url: `data:text/html,${encodeURIComponent(`${asset.html}<!--`)}`,
    expiresAt: Date.now() + 60 * 60_000,
  })) as never,
}));
vi.mock(import("../../state/queries"), async (original) => ({
  ...(await original()),
  useTurnItemDetail: (() => ({ data: undefined })) as never,
}));
// The tool definition query would discover a real environment; the app gets no definition.
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({ data: null, error: null })) as never,
}));
vi.mock(import("../../hooks/useHtmlRenderTheme"), async (original) => ({
  ...(await original()),
  useHtmlRenderTheme: (() => ({ appearance: "light", variables: {} })) as never,
}));

import { act, fakeTimers, render as renderUi } from "../../../test/render";
import { McpAppFrame } from "./McpAppFrame";

// Playwright evaluates with a user gesture, and the provider evaluates when the first vi.mock
// registers, so this file starts with activation no one gave the page until it lapses.
const idlePage = () =>
  vi.waitFor(() => expect(navigator.userActivation.isActive).toBe(false), { timeout: 10_000 });

function setup() {
  // The host notes the activation the page had when its module loaded; start past it.
  let skew = 5_000;
  serve(APP_HTML);
  // Advance the host cooldown without manufacturing browser user activation.
  const now = performance.now.bind(performance);
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now() + skew);
  const answers: string[] = [];
  let answered: (() => void) | undefined;
  const onProbe = (event: MessageEvent) => {
    const probe = (event.data as { readonly probe?: unknown } | null)?.probe;
    if (typeof probe !== "string") return;
    answers.push(probe);
    answered?.();
  };
  window.addEventListener("message", onProbe);
  const nextAnswer = async (action: () => Promise<unknown>) => {
    const seen = answers.length;
    const answer = new Promise<string>((resolve) => {
      answered = () => {
        if (answers.length > seen) resolve(answers[seen]!);
      };
    });
    await action();
    return answer;
  };

  const isFullscreen = () => document.querySelector("[data-mcp-app-fullscreen]") !== null;

  const renderApp = async (server = "srv", tool = "show") => {
    return renderUi(
      <McpAppFrame
        environmentId={EnvironmentId.make("env")}
        threadId={ThreadId.make("thread")}
        conversationThreadId={ThreadId.make("thread")}
        itemId={TurnItemId.make("item")}
        revision="1"
        app={{ attachmentId: "app", server, tool, resourceUri: `ui://${server}/app` }}
        onSendMessage={undefined}
      />,
    );
  };

  const retry = () =>
    nextAnswer(async () => {
      document.querySelector("iframe")!.contentWindow!.postMessage("retry", "*");
    });

  return {
    renderApp,
    nextAnswer,
    retry,
    isFullscreen,
    advance: (ms: number) => {
      skew += ms;
    },
    [Symbol.dispose]() {
      window.removeEventListener("message", onProbe);
      clock.mockRestore();
    },
  };
}

it("keeps load and idle retries inline even after the page-input cooldown", async () => {
  await idlePage();
  using fixture = setup();
  await using screens = new AsyncDisposableStack();
  const { renderApp, nextAnswer, retry, isFullscreen, advance } = fixture;
  expect(
    await nextAnswer(async () => {
      screens.use(await renderApp());
    }),
  ).toBe("load:inline");
  advance(5_000);
  expect(await retry()).toBe("retry:inline");
  expect(await retry()).toBe("retry:inline");
  expect(isFullscreen()).toBe(false);
});

it("allows an app click immediately after loading on an idle page", async () => {
  await idlePage();
  using fixture = setup();
  await using screens = new AsyncDisposableStack();
  const { renderApp, nextAnswer, isFullscreen } = fixture;
  expect(
    await nextAnswer(async () => {
      screens.use(await renderApp());
    }),
  ).toBe("load:inline");
  const appButton = page
    .frameLocator(page.getByTitle("srv app"))
    .getByRole("button", { name: "Open full screen" });
  expect(await nextAnswer(() => userEvent.click(appButton))).toBe("tap:fullscreen");
  expect(isFullscreen()).toBe(true);
});

it("opens full screen only from a tap in the app, never from activation the page got elsewhere", async () => {
  using fixture = setup();
  await using screens = new AsyncDisposableStack();
  const { renderApp, nextAnswer, isFullscreen, advance } = fixture;
  const appButton = page
    .frameLocator(page.getByTitle("srv app"))
    .getByRole("button", { name: "Open full screen" });
  const elsewhere = document.body.appendChild(document.createElement("button"));
  using _elsewhere = { [Symbol.dispose]: () => elsewhere.remove() };
  elsewhere.textContent = "Elsewhere";
  const tapApp = async () => {
    advance(5_000);
    expect(await nextAnswer(() => userEvent.click(appButton))).toBe("tap:fullscreen");
    expect(isFullscreen()).toBe(true);
  };

  // The click that opens a thread still activates the page as its app loads.
  const load = nextAnswer(async () => {
    await userEvent.click(elsewhere);
    screens.use(await renderApp());
  });
  expect(await load).toBe("load:inline");
  expect(isFullscreen()).toBe(false);

  await tapApp();
  const exit = page.getByRole("button", { name: "Exit full screen" });
  expect(await nextAnswer(() => userEvent.click(exit))).toBe("exit:inline");
  expect(isFullscreen()).toBe(false);

  advance(5_000);
  expect(await nextAnswer(() => userEvent.click(elsewhere))).toBe("blur:inline");
  expect(isFullscreen()).toBe(false);

  // Escape activates nothing, but the tap that opened full screen still does.
  await tapApp();
  (await exit.element()).focus();
  expect(await nextAnswer(() => userEvent.keyboard("{Escape}"))).toBe("exit:inline");
  expect(isFullscreen()).toBe(false);
});

it("holds a connected app's card to the same tap-only full screen", async () => {
  using fixture = setup();
  await using screens = new AsyncDisposableStack();
  const { renderApp, nextAnswer, isFullscreen, advance } = fixture;
  const elsewhere = document.body.appendChild(document.createElement("button"));
  using _elsewhere = { [Symbol.dispose]: () => elsewhere.remove() };
  elsewhere.textContent = "Elsewhere";
  const load = nextAnswer(async () => {
    await userEvent.click(elsewhere);
    screens.use(await renderApp(LECTURN_MCP_APP_SERVER));
  });
  expect(await load).toBe("load:inline");
  expect(isFullscreen()).toBe(false);

  advance(5_000);
  const appButton = page
    .frameLocator(page.getByTitle(`${LECTURN_MCP_APP_SERVER} app`))
    .getByRole("button", { name: "Open full screen" });
  expect(await nextAnswer(() => userEvent.click(appButton))).toBe("tap:fullscreen");
  expect(isFullscreen()).toBe(true);
});

it("opens the Squire showcase full size from its Expand button, and back to its summary", async () => {
  using fixture = setup();
  const { renderApp, isFullscreen, advance } = fixture;
  serve(SHOWCASE_HTML);
  await using _screen = await renderApp(LECTURN_MCP_APP_SERVER, "squire_publish_showcase");
  const app = page.frameLocator(page.getByTitle(`${LECTURN_MCP_APP_SERVER} app`));
  const cardHeight = () =>
    document.querySelector<HTMLElement>("[data-testid=mcp-app-card]")!.offsetHeight;
  // Inline, the card is its header, counts, and Expand: the map and items wait for full size.
  await vi.waitFor(() => expect(cardHeight()).not.toBe(320));
  const compact = cardHeight();
  expect(compact).toBeLessThan(400);

  // Past the cooldown on activation the page may already hold.
  advance(5_000);
  await userEvent.click(app.getByRole("button", { name: "Expand" }));
  await vi.waitFor(() => expect(isFullscreen()).toBe(true));
  // Clicking waits for the item to be visible, which it is only at full size.
  await userEvent.click(app.getByText("Both threads edit src/ledger.ts"));

  await userEvent.click(page.getByRole("button", { name: "Exit full screen" }));
  expect(isFullscreen()).toBe(false);
  await vi.waitFor(() => expect(cardHeight()).toBe(compact));
});

const nextInitializedFrom = () =>
  new Promise<MessageEventSource>((resolve) => {
    const listen = (event: MessageEvent) => {
      if (event.source === null || event.data?.method !== "ui/notifications/initialized") return;
      window.removeEventListener("message", listen);
      resolve(event.source);
    };
    window.addEventListener("message", listen);
  });

it("keeps a reopened app when the old document's second teardown finishes late", async () => {
  serve(CLOSING_APP_HTML);
  const firstInitialized = nextInitializedFrom();
  await using screen = await renderUi(
    <McpAppFrame
      environmentId={EnvironmentId.make("environment")}
      threadId={ThreadId.make("thread")}
      conversationThreadId={ThreadId.make("thread")}
      itemId={TurnItemId.make("item")}
      revision="1"
      app={{
        attachmentId: "attachment",
        server: "Demo",
        tool: "show",
        resourceUri: "ui://demo/app",
      }}
      onSendMessage={undefined}
    />,
  );
  const firstApp = await firstInitialized;
  using _timers = fakeTimers();

  (firstApp as Window).postMessage("close", "*");
  await userEvent.click(screen.getByRole("button", { name: "Show app" }));
  await expect.element(screen.getByTitle("Demo app")).toBeInTheDocument();

  await act(() => vi.advanceTimersByTimeAsync(2_000));
  expect(screen.getByRole("button", { name: "Show app" }).query()).toBeNull();
  await expect.element(screen.getByTitle("Demo app")).toBeInTheDocument();
});

it("ignores a page the app's frame navigated to", async () => {
  serve(NAVIGATING_APP_HTML);
  const element = () => (
    <McpAppFrame
      environmentId={EnvironmentId.make("environment")}
      threadId={ThreadId.make("thread")}
      conversationThreadId={ThreadId.make("thread")}
      itemId={TurnItemId.make("item")}
      revision="1"
      app={{
        attachmentId: "attachment",
        server: "Demo",
        tool: "show",
        resourceUri: "ui://demo/app",
      }}
      onSendMessage={undefined}
    />
  );
  await using screen = await renderUi(element());
  const frame = screen.getByTitle("Demo app").element() as HTMLIFrameElement;
  const row = frame.parentElement!.parentElement!;
  // The app resizes only after the host's answer reached it, so the bridge works both ways.
  await expect.element(row).toHaveStyle({ height: "321px" });

  // A tool update hands the row an equal app in a new object, which re-attaches the host.
  await screen.rerender(element());
  frame.contentWindow!.postMessage("leave", "*");
  await expect
    .element(screen.getByText("The Demo app left its page and was stopped"))
    .toBeInTheDocument();
  expect(row.style.height).toBe("321px");
});

// A server that predates the document bootstrap serves the app without it.
it.each([
  ["the app's own page", `<script>${HOST_REQUESTS}</script>`],
  [
    "a page the app navigated to",
    `<script>location.href = ${JSON.stringify(REQUESTING_URL)};</script>`,
  ],
])("gives no bridge to %s when the document bootstrap is missing", async (_page, html) => {
  serve(html);
  await using screen = await renderUi(
    <McpAppFrame
      environmentId={EnvironmentId.make("environment")}
      threadId={ThreadId.make("thread")}
      conversationThreadId={ThreadId.make("thread")}
      itemId={TurnItemId.make("item")}
      revision="1"
      app={{
        attachmentId: "attachment",
        server: "Demo",
        tool: "show",
        resourceUri: "ui://demo/app",
      }}
      onSendMessage={undefined}
    />,
  );

  await expect
    .element(
      screen.getByText(
        "The Demo app needs a newer Lecturn server on this environment. Update the server to use it.",
      ),
    )
    .toBeInTheDocument();
  expect(screen.getByTitle("Demo app").query()).toBeNull();
  expect(commands.labels).toEqual([]);
});

it("answers an app whose document carries the bootstrap", async () => {
  serve(injectMcpAppDocumentBootstrap(`<script>${HOST_REQUESTS}</script>`));
  await using screen = await renderUi(
    <McpAppFrame
      environmentId={EnvironmentId.make("environment")}
      threadId={ThreadId.make("thread")}
      conversationThreadId={ThreadId.make("thread")}
      itemId={TurnItemId.make("item")}
      revision="1"
      app={{
        attachmentId: "attachment",
        server: "Demo",
        tool: "show",
        resourceUri: "ui://demo/app",
      }}
      onSendMessage={undefined}
    />,
  );
  const frame = screen.getByTitle("Demo app").element() as HTMLIFrameElement;
  await expect.element(frame.parentElement!.parentElement!).toHaveStyle({ height: "777px" });
  await vi.waitFor(() =>
    expect(commands.labels.toSorted()).toEqual([
      "environment-command:mcp-apps:call-tool",
      "environment-command:mcp-apps:read-resource",
      "environment-command:mcp-apps:tool-info",
      "environment-command:mcp-apps:update-model-context",
    ]),
  );
});
