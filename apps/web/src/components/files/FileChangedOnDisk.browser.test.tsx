import "~/index.css";
import {
  EnvironmentId,
  PROJECT_FILE_ABSENT_VERSION,
  ProjectReadFileError,
  ProjectWriteFileError,
  ThreadId,
  WS_METHODS,
  type AuthSessionState,
  type ProjectReadFileInput,
  type ProjectReadFileResult,
  type ProjectWriteFileInput,
} from "@lecturn/contracts";
import { EnvironmentRpcUnavailableError } from "@lecturn/client-runtime/rpc";
import { DEFAULT_THEMES, preloadHighlighter } from "@pierre/diffs";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import * as RpcClientError from "effect/rpc/RpcClientError";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render, type Screen } from "../../../test/render";

/** The server's side: one file on disk, and answers that a test can hold back. */
const server = vi.hoisted(() => ({
  disk: null as string | null,
  /** A folder took the place of the file. */
  folder: false,
  knowsVersions: true,
  readsFail: false,
  /** Only `answered` and `lost` write; the answer to `lost` never arrives. */
  writeOutcome: "answered" as "answered" | "failed" | "server-disk-full" | "lost" | "offline",
  readsHeld: null as Promise<void> | null,
  writesHeld: null as Promise<void> | null,
  writes: [] as Array<ProjectWriteFileInput>,
}));
const versionOf = (contents: string | null) =>
  !server.knowsVersions || server.folder
    ? undefined
    : contents === null
      ? PROJECT_FILE_ABSENT_VERSION
      : `version of ${contents}`;

async function readFile(input: ProjectReadFileInput): Promise<ProjectReadFileResult> {
  const contents = server.disk;
  await server.readsHeld;
  if (server.folder) {
    const { cwd, relativePath } = input;
    throw new ProjectReadFileError({ cwd, relativePath, failure: "path_not_file" });
  }
  if (server.readsFail || (contents === null && input.allowMissing !== true)) {
    throw new ProjectReadFileError({
      cwd: input.cwd,
      relativePath: input.relativePath,
      failure: "operation_failed",
      operation: contents === null ? "realpath-target" : "read",
    });
  }
  if (contents === null) {
    const { relativePath } = input;
    return { relativePath, contents: "", byteLength: 0, truncated: false, exists: false };
  }
  return {
    relativePath: input.relativePath,
    contents,
    byteLength: contents.length,
    truncated: false,
    version: versionOf(contents),
  };
}

async function writeFile({ input }: { readonly input: ProjectWriteFileInput }) {
  server.writes.push(input);
  await server.writesHeld;
  const { cwd, relativePath } = input;
  const refuse = (error: unknown) => AsyncResult.failure(Cause.fail(error));
  if (server.writeOutcome === "offline") {
    return refuse(
      new EnvironmentRpcUnavailableError({
        environmentId: "file-changed-on-disk",
        message: "not connected",
      }),
    );
  }
  const currentVersion = versionOf(server.disk);
  if (
    server.knowsVersions &&
    input.expectedVersion !== undefined &&
    (currentVersion === undefined || input.expectedVersion !== currentVersion) &&
    (server.folder || input.contents !== server.disk)
  ) {
    return refuse(
      new ProjectWriteFileError({ cwd, relativePath, failure: "file_changed", currentVersion }),
    );
  }
  if (server.folder || server.writeOutcome === "failed") {
    return refuse(new ProjectWriteFileError({ cwd, relativePath, failure: "operation_failed" }));
  }
  if (server.writeOutcome === "server-disk-full") {
    const failure = { failure: "operation_failed", serverDiskUnwritable: true } as const;
    return refuse(new ProjectWriteFileError({ cwd, relativePath, ...failure }));
  }
  server.disk = input.contents;
  if (server.writeOutcome === "lost") {
    return refuse(
      new RpcClientError.RpcClientError({
        reason: new RpcClientError.RpcClientDefect({ message: "socket closed", cause: null }),
      }),
    );
  }
  return AsyncResult.success({
    relativePath: input.relativePath,
    version: versionOf(input.contents),
  });
}

vi.mock(import("@lecturn/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  runAtomCommand: ((_registry: unknown, _command: unknown, request: never) =>
    writeFile(request)) as never,
}));
// The app's connection runtime dials real servers; this one answers reads from the disk above.
vi.mock(import("~/state/projects"), async (original) => {
  const { createProjectEnvironmentAtoms } = await import("@lecturn/client-runtime/state/projects");
  const connection = await import("@lecturn/client-runtime/connection");
  const { Atom } = await import("effect/reactivity");
  const Effect = await import("effect/Effect");
  const Layer = await import("effect/Layer");
  const Option = await import("effect/Option");
  const Stream = await import("effect/Stream");
  const SecureRandom = await import("effect/crypto/SecureRandom");
  const SubscriptionRef = await import("effect/SubscriptionRef");
  const { EnvironmentRegistry, EnvironmentSupervisor } = connection;
  const registry = Effect.gen(function* () {
    const supervisor = {
      target: { environmentId: "file-changed-on-disk" },
      session: yield* SubscriptionRef.make(
        Option.some({
          client: {
            [WS_METHODS.projectsReadFile]: (input: ProjectReadFileInput) =>
              Effect.tryPromise({
                try: () => readFile(input),
                catch: (error) => error as ProjectReadFileError,
              }),
          },
        }),
      ),
      state: yield* SubscriptionRef.make({
        ...connection.AVAILABLE_CONNECTION_STATE,
        phase: "connected" as const,
      }),
    } as never;
    return {
      run: (_environmentId, effect) =>
        Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      followStream: (_environmentId, stream) =>
        Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
    } as (typeof EnvironmentRegistry.EnvironmentRegistry)["Service"];
  });
  const runtime = Atom.runtime(
    Layer.mergeAll(
      Layer.effect(EnvironmentRegistry.EnvironmentRegistry, registry),
      Layer.succeed(
        SecureRandom.SecureRandom,
        SecureRandom.make((size) => new Uint8Array(size)),
      ),
    ),
  );
  return {
    ...(await original()),
    projectEnvironment: createProjectEnvironmentAtoms(runtime, {
      projectAtom: () => Atom.make(null),
    }) as never,
  };
});
vi.mock(import("~/state/session"), async (original) => {
  const actual = await original();
  const { Atom, AsyncResult: Result } = await import("effect/reactivity");
  const session = Atom.make(Result.initial<AuthSessionState>());
  return {
    ...actual,
    environmentSession: { ...actual.environmentSession, sessionStateAtom: () => session },
    readEnvironmentScope: () => true,
    useEnvironmentScope: () => true,
  };
});
vi.mock(import("~/state/filesystem"), async (original) => ({
  ...(await original()),
  useFilesystemReadAccess: () => ({ canReadFiles: true, isPending: false, error: null }),
}));
vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const noConfig = Atom.make(null);
  return {
    ...actual,
    serverEnvironment: { ...actual.serverEnvironment, configValueAtom: (() => noConfig) as never },
  };
});
vi.mock(import("~/remoteOpen"), async (original) => ({
  ...(await original()),
  useRemoteOpenState: () => ({ mode: "local-exec" }) as never,
  useRemoteOpenResolution: () => ({ state: { mode: "local-exec" }, isResolved: true }) as never,
}));
vi.mock(import("~/hooks/useTheme"), async (original) => ({
  ...(await original()),
  useTheme: () => ({ resolvedTheme: "dark" }) as never,
}));
vi.mock(import("~/browser/previewRuntime"), async (original) => ({
  ...(await original()),
  usePreviewAvailable: () => false,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentHttpBaseUrl: () => null,
}));
vi.mock(import("./FileBreadcrumbs"), () => ({ FileBreadcrumbs: () => <nav /> }));
vi.mock(import("./FileBrowserPanel"), () => ({ default: () => <nav /> }));
vi.mock(import("../DiffWorkerPoolProvider"), () => ({
  DiffWorkerPoolProvider: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));

import { ToastProvider, toastManager } from "~/components/ui/toast";
import { AppAtomRegistryProvider, appAtomRegistry } from "~/rpc/atomRegistry";
import FilePreviewPanel from "./FilePreviewPanel";
import { getProjectFileQueryAtom } from "./projectFilesQueryState";

const environmentId = EnvironmentId.make("file-changed-on-disk");
const threadRef = { environmentId, threadId: ThreadId.make("thread") };
const wait = { timeout: 5_000 };
const CHANGED = "The file changed on disk while you were editing. Your changes are not saved.";
const DELETED = "The file was deleted while you were editing. Your changes are not saved.";
const NOT_SAVED = "The file could not be saved.";
const CHANGED_AGAIN = "The file changed again in the meantime and was not overwritten.";
const LOAD = "Load the file and drop my changes";
const OVERWRITE = "Overwrite the file";
const MISSING = "The file could not be accessed or read. It may be missing or inaccessible.";

let files = 0;
let otherFile = "";
async function setup(
  options: { readonly knowsVersions?: boolean; readonly relativePath?: string } = {},
) {
  localStorage.setItem("lecturn.fileExplorerOpen", "false");
  await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["typescript"] });
  server.disk = "old";
  server.folder = false;
  server.knowsVersions = options.knowsVersions ?? true;
  server.readsFail = false;
  server.writeOutcome = "answered";
  server.readsHeld = null;
  server.writesHeld = null;
  server.writes = [];
  // Drafts and cached reads outlive a test, so each one edits its own file.
  files += 1;
  otherFile = `other-${files}.ts`;
  const relativePath = options.relativePath ?? `file-${files}.ts`;
  // A new listener would close the save session, which writes the draft at once.
  const onPendingChange = vi.fn();
  const panel = (workspaceMutationId: string | null = null, path = relativePath) => (
    <div style={{ width: 700, height: 200, display: "flex", flexDirection: "column" }}>
      <FilePreviewPanel
        environmentId={environmentId}
        cwd="/workspace"
        projectName="Project"
        relativePath={path}
        threadRef={threadRef}
        composerDraftTarget={threadRef}
        keybindings={[]}
        availableEditors={[]}
        openInShortcutEnabled={false}
        revealLine={null}
        revealRequestId={0}
        onOpenFile={vi.fn()}
        onNavigateFolder={vi.fn()}
        folderTrail={undefined}
        onPendingChange={onPendingChange}
        selectedFilePending={false}
        workspaceMutationId={workspaceMutationId}
      />
    </div>
  );
  const ui = (children: ReactNode) => <AppAtomRegistryProvider>{children}</AppAtomRegistryProvider>;
  return { relativePath, panel, ui };
}

const editors = (screen: Screen) =>
  [...screen.container.querySelectorAll("diffs-container")].map((element) =>
    element.shadowRoot?.querySelector<HTMLElement>('[data-content][contenteditable="true"]'),
  );
const editorShows = (screen: Screen, text: string, index = 0) =>
  vi.waitFor(() => expect(editors(screen)[index]?.textContent).toContain(text), wait);

async function type(screen: Screen, text: string, index = 0) {
  await vi.waitFor(() => expect(editors(screen)[index]).toBeTruthy(), wait);
  await userEvent.click(editors(screen)[index]!);
  await userEvent.keyboard(`{Home}${text}`);
  await editorShows(screen, text, index);
}

/** By the time this later edit has gone out, an earlier edit of any other file would have too. */
async function saveOtherFile(screen: Screen, index = 0) {
  await type(screen, "other ", index);
  await vi.waitFor(
    () => expect(server.writes.map((write) => write.relativePath)).toContain(otherFile),
    wait,
  );
}

function hold() {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held, release };
}

const question = (screen: Screen) => screen.getByRole("button", { name: OVERWRITE });
const announcement = (screen: Screen, text: string) => screen.getByRole("alert").getByText(text);
const writesTo = (relativePath: string) =>
  server.writes.filter((write) => write.relativePath === relativePath);

/** The user typed "mine" into a file that was deleted. The other file is open below it. */
async function openDeletedConflict() {
  const h = await setup();
  const panels = (file: ReactNode) =>
    h.ui([<div key={0}>{file}</div>, <div key={1}>{h.panel(null, otherFile)}</div>]);
  const screen = await render(panels(h.panel()));
  await editorShows(screen, "old", 0);
  await editorShows(screen, "old", 1);
  server.disk = null;
  await type(screen, "mine ");
  await expect.element(question(screen), wait).toBeVisible();
  return { ...h, panels, screen };
}

/** The user typed "mine" into a file that someone else had changed to "theirs". */
async function openConflict(count = 1) {
  const h = await setup();
  const panels = h.ui(
    Array.from({ length: count }, (_, index) => <div key={index}>{h.panel()}</div>),
  );
  const screen = await render(panels);
  await editorShows(screen, "old");
  server.disk = "theirs";
  await type(screen, "mine ");
  await vi.waitFor(() => expect(server.writes).toHaveLength(1), wait);
  await expect.element(screen.getByText(CHANGED).first(), wait).toBeVisible();
  return { ...h, screen };
}

describe("a file that changed on disk while it was edited", () => {
  it("is not overwritten by text typed while the new contents were loading", async () => {
    const h = await setup();
    await using screen = await render(h.ui(h.panel("mutation-1")));
    await editorShows(screen, "old");

    server.disk = "theirs";
    const reads = hold();
    server.readsHeld = reads.held;
    await screen.rerender(h.ui(h.panel("mutation-2")));
    await type(screen, "mine ");
    await vi.waitFor(() => expect(server.writes).toHaveLength(1), wait);
    reads.release();

    expect(server.disk).toBe("theirs");
    await expect.element(screen.getByText(CHANGED), wait).toBeVisible();
    await editorShows(screen, "mine old");
  });

  it("stops saving on its own until the user chooses, and overwrites on request", async () => {
    const h = await openConflict();
    await using screen = h.screen;
    await screen.rerender(
      h.ui([<div key={0}>{h.panel()}</div>, <div key={1}>{h.panel(null, otherFile)}</div>]),
    );
    await type(screen, "more ");
    await saveOtherFile(screen, 1);
    expect(server.writes.filter((write) => write.relativePath === h.relativePath)).toHaveLength(1);

    server.disk = "theirs";
    await userEvent.click(screen.getByRole("button", { name: OVERWRITE }).first());
    await vi.waitFor(() => expect(server.disk).toBe("more mine old"), wait);
    await expect.element(screen.getByText(CHANGED)).not.toBeInTheDocument();
    expect(server.writes.at(-1)?.expectedVersion).toBe("version of theirs");

    await type(screen, "again ");
    await vi.waitFor(() => expect(server.disk).toBe("again more mine old"), wait);
  });

  it("asks again when the file changed once more before the overwrite", async () => {
    const h = await openConflict();
    await using screen = h.screen;
    server.disk = "newer";
    await userEvent.click(screen.getByRole("button", { name: OVERWRITE }));
    await vi.waitFor(() => expect(server.writes).toHaveLength(2), wait);
    await expect.element(screen.getByText(CHANGED), wait).toBeVisible();
    expect(server.disk).toBe("newer");
  });

  it("loads the file on request, and later edits build on it", async () => {
    const h = await openConflict();
    await using screen = h.screen;
    await userEvent.click(screen.getByRole("button", { name: LOAD }));
    await editorShows(screen, "theirs");
    await expect.element(screen.getByText(CHANGED)).not.toBeInTheDocument();
    expect(server.disk).toBe("theirs");

    await type(screen, "after ");
    await vi.waitFor(() => expect(server.disk).toBe("after theirs"), wait);
    expect(server.writes).toHaveLength(2);
  });

  it.each([LOAD, OVERWRITE])("goes back to the editor after '%s' by keyboard", async (name) => {
    const h = await openConflict();
    await using screen = h.screen;
    screen.getByRole("button", { name }).element().focus();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(
      () => expect(document.activeElement).toBe(screen.container.querySelector("diffs-container")),
      wait,
    );
  });

  it("does not go on showing the dropped draft when the file cannot be read", async () => {
    const h = await setup();
    await using screen = await render(h.ui(h.panel()));
    await editorShows(screen, "old");
    server.disk = "theirs";
    server.readsFail = true;
    await type(screen, "mine ");
    await userEvent.click(screen.getByRole("button", { name: LOAD }), wait);
    await vi.waitFor(() => expect(editors(screen)[0]?.textContent).toBe("old"), wait);
  });

  it("keeps the draft and the question when the file is closed and opened again", async () => {
    const h = await openConflict();
    await using screen = h.screen;
    await screen.rerender(h.ui(h.panel(null, otherFile)));
    await saveOtherFile(screen);
    expect(server.writes.filter((write) => write.relativePath === h.relativePath)).toHaveLength(1);

    server.disk = "theirs";
    await screen.rerender(h.ui(h.panel()));
    await editorShows(screen, "mine old");
    await expect.element(screen.getByText(CHANGED), wait).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: OVERWRITE }));
    await vi.waitFor(() => expect(server.disk).toBe("mine old"), wait);
  });

  it("says so when the save made on closing the file is refused", async () => {
    using toast = vi.spyOn(toastManager, "add");
    const h = await setup();
    await using screen = await render(h.ui(h.panel()));
    await editorShows(screen, "old");
    server.disk = "theirs";
    await type(screen, "mine ");
    await screen.rerender(h.ui(null));
    await vi.waitFor(() => expect(toast).toHaveBeenCalledOnce(), wait);
    expect(toast.mock.lastCall?.[0].title).toContain(h.relativePath);
    expect(server.disk).toBe("theirs");
    await screen.rerender(h.ui(h.panel()));
    await editorShows(screen, "mine old");
    await expect.element(screen.getByText(CHANGED), wait).toBeVisible();
  });

  it("asks in every panel on the file, and one answer settles all of them", async () => {
    const h = await openConflict(2);
    await using screen = h.screen;
    expect(screen.getByText(CHANGED).elements()).toHaveLength(2);
    await editorShows(screen, "mine old", 1);
    await userEvent.click(screen.getByRole("button", { name: LOAD }).last());
    await editorShows(screen, "theirs", 0);
    await editorShows(screen, "theirs", 1);
    expect(screen.getByText(CHANGED).elements()).toHaveLength(0);
    // The dropped text must not come back when the panels close.
    await screen.rerender(h.ui(h.panel(null, otherFile)));
    await saveOtherFile(screen);
    expect(server.writes.filter((write) => write.relativePath === h.relativePath)).toHaveLength(1);
  });
});

describe("a failed overwrite", () => {
  it("is announced in the question each time, with no notice over its buttons", async () => {
    using toast = vi.spyOn(toastManager, "add");
    const h = await openConflict();
    await using screen = h.screen;
    await expect.element(screen.getByText(NOT_SAVED)).not.toBeInTheDocument();
    server.writeOutcome = "failed";
    const announced = new Set<Element>();
    for (const attempt of [1, 2]) {
      await userEvent.click(question(screen));
      await vi.waitFor(() => expect(server.writes).toHaveLength(1 + attempt), wait);
      await expect.element(announcement(screen, NOT_SAVED), wait).toBeVisible();
      // A screen reader speaks an alert that appears, not one that stays.
      announced.add(screen.getByRole("alert").element());
      expect(announced.size).toBe(attempt);
    }
    await editorShows(screen, "mine old");

    server.writeOutcome = "answered";
    await userEvent.click(question(screen));
    await vi.waitFor(() => expect(server.disk).toBe("mine old"), wait);
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
    expect(toast).not.toHaveBeenCalled();
  });

  it("says that the file changed again, until the user loads it", async () => {
    using toast = vi.spyOn(toastManager, "add");
    const h = await openConflict();
    await using screen = h.screen;
    server.disk = "newer";
    await userEvent.click(question(screen));
    await expect.element(announcement(screen, CHANGED_AGAIN), wait).toBeVisible();
    await expect.element(screen.getByText(NOT_SAVED)).not.toBeInTheDocument();
    expect(toast).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: LOAD }));
    await editorShows(screen, "newer");
    server.disk = "theirs";
    await type(screen, "after ");
    await expect.element(screen.getByText(CHANGED), wait).toBeVisible();
    await expect.element(screen.getByText(CHANGED_AGAIN)).not.toBeInTheDocument();
  });

  it.each(["another file is open", "the file is closed", "the panel is hidden"])(
    "is reported by a notice when %s",
    async (place) => {
      using toast = vi.spyOn(toastManager, "add");
      const h = await openConflict();
      await using screen = h.screen;
      server.writeOutcome = "failed";
      const writes = hold();
      server.writesHeld = writes.held;
      await userEvent.click(question(screen));
      await vi.waitFor(() => expect(server.writes).toHaveLength(2), wait);
      if (place === "another file is open") await screen.rerender(h.ui(h.panel(null, otherFile)));
      else if (place === "the file is closed") await screen.rerender(h.ui(null));
      else screen.container.style.display = "none";
      writes.release();

      await vi.waitFor(() => expect(toast).toHaveBeenCalledOnce(), wait);
      expect(toast.mock.lastCall?.[0]).toMatchObject({
        type: "error",
        description: h.relativePath,
      });
      if (place === "the panel is hidden") return;
      expect(screen.getByText(NOT_SAVED).elements()).toHaveLength(0);
      await screen.rerender(h.ui(h.panel()));
      await expect.element(announcement(screen, NOT_SAVED), wait).toBeVisible();
    },
  );
});

describe("a save refused for lack of room on the server's own disk", () => {
  const SERVER_DISK =
    "The file was not saved, because the disk where the server keeps its own data is full or read-only.";

  it("keeps the draft, and saves it with the next edit once there is room", async () => {
    const h = await setup();
    await using screen = await render(h.ui(h.panel()));
    await editorShows(screen, "old");
    server.writeOutcome = "server-disk-full";
    await type(screen, "mine ");
    await vi.waitFor(() => expect(server.writes).toHaveLength(1), wait);
    await screen.rerender(h.ui(null));
    await vi.waitFor(() => expect(server.writes).toHaveLength(2), wait);
    await screen.rerender(h.ui(h.panel()));
    await editorShows(screen, "mine old");
    expect(server.disk).toBe("old");

    server.writeOutcome = "answered";
    await type(screen, "more ");
    await vi.waitFor(() => expect(server.disk).toBe("more mine old"), wait);
  });

  it("says so once, however often the editor tries again", async () => {
    const h = await setup();
    await using screen = await render(h.ui(<ToastProvider>{h.panel()}</ToastProvider>));
    await editorShows(screen, "old");
    // Notices of earlier tests wait for the first provider.
    toastManager.close();
    await expect.element(page.getByText(SERVER_DISK), wait).not.toBeInTheDocument();
    server.writeOutcome = "server-disk-full";
    await type(screen, "mine ");
    await vi.waitFor(() => expect(server.writes).toHaveLength(1), wait);
    await expect.element(page.getByText(SERVER_DISK), wait).toBeVisible();
    await type(screen, "more ");
    await vi.waitFor(() => expect(server.writes).toHaveLength(2), wait);
    await editorShows(screen, "more mine old");
    expect(page.getByText(SERVER_DISK).elements()).toHaveLength(1);
  });

  it("is named as well when the user overwrites a changed file", async () => {
    using toast = vi.spyOn(toastManager, "add");
    const h = await openConflict();
    await using screen = h.screen;
    server.writeOutcome = "server-disk-full";
    await userEvent.click(question(screen));
    await vi.waitFor(() => expect(toast).toHaveBeenCalledOnce(), wait);
    expect(toast.mock.lastCall?.[0]).toMatchObject({ type: "error", description: SERVER_DISK });
    await editorShows(screen, "mine old");
  });
});

describe("a browser that cannot tell whether the question is on screen", () => {
  it.each(["shown", "broken"])(
    "goes on asking and saving when the notice is %s",
    async (notice) => {
      const { checkVisibility } = Element.prototype;
      using _browser = {
        [Symbol.dispose]: () => void Object.assign(Element.prototype, { checkVisibility }),
      };
      Reflect.deleteProperty(Element.prototype, "checkVisibility");
      using toast = vi.spyOn(toastManager, "add").mockImplementation(() => {
        if (notice === "broken") throw new Error("no notice");
        return "notice";
      });
      using _log = vi.spyOn(console, "error").mockImplementation(() => {});

      const h = await setup();
      await using screen = await render(h.ui(h.panel()));
      await editorShows(screen, "old");
      server.disk = "theirs";
      await type(screen, "mine ");
      await vi.waitFor(() => expect(toast).toHaveBeenCalledTimes(1), wait);
      await expect.element(question(screen), wait).toBeInTheDocument();

      server.disk = "newer";
      await userEvent.click(question(screen));
      await vi.waitFor(() => expect(server.writes).toHaveLength(2), wait);
      await expect.element(announcement(screen, CHANGED_AGAIN), wait).toBeInTheDocument();
      expect(toast).toHaveBeenCalledTimes(2);

      await userEvent.click(question(screen));
      await vi.waitFor(() => expect(server.disk).toBe("mine old"), wait);
      await type(screen, "more ");
      await vi.waitFor(() => expect(server.disk).toBe("more mine old"), wait);
    },
  );
});

describe("the text that a save is based on", () => {
  it("is what the editor shows, also when the file goes back to an earlier text", async () => {
    const h = await setup();
    await using screen = await render(h.ui(h.panel("mutation-0")));
    await editorShows(screen, "old");
    for (const round of [1, 2]) {
      await type(screen, "mine ");
      await vi.waitFor(() => expect(server.disk).toBe("mine old"), wait);
      server.disk = "old";
      await screen.rerender(h.ui(h.panel(`mutation-${round}`)));
      await vi.waitFor(() => expect(editors(screen)[0]?.textContent).toBe("old"), wait);
    }
    await type(screen, "after ");
    await vi.waitFor(() => expect(server.disk).toBe("after old"), wait);
    expect(server.writes.at(-1)?.expectedVersion).toBe("version of old");
  });

  it("stays the one a draft was typed in when newer text is read before the save", async () => {
    const h = await setup();
    await using screen = await render(h.ui(h.panel("mutation-1")));
    await editorShows(screen, "old");
    await type(screen, "mine ");
    server.disk = "theirs";
    await screen.rerender(h.ui(h.panel("mutation-2")));
    const query = getProjectFileQueryAtom(environmentId, "/workspace", h.relativePath);
    await vi.waitFor(
      () => expect(appAtomRegistry.get(query)).toMatchObject({ value: { contents: "theirs" } }),
      wait,
    );
    await type(screen, "more ");

    await expect.element(question(screen), wait).toBeVisible();
    expect(server.disk).toBe("theirs");
  });

  it("is the file when the draft on screen is dropped for an earlier draft on disk", async () => {
    const h = await openConflict();
    await using screen = h.screen;
    await screen.rerender(h.ui(null));
    await screen.rerender(h.ui(h.panel()));
    await editorShows(screen, "mine old");
    await type(screen, "more ");
    server.disk = "mine old";
    await userEvent.click(screen.getByRole("button", { name: LOAD }));
    await vi.waitFor(() => expect(editors(screen)[0]?.textContent).toBe("mine old"), wait);
    await type(screen, "after ");
    await vi.waitFor(() => expect(server.disk).toBe("after mine old"), wait);
  });

  it("is the file after an undo that brings a dropped draft back", async () => {
    const h = await openConflict();
    await using screen = h.screen;
    await userEvent.click(screen.getByRole("button", { name: LOAD }));
    await editorShows(screen, "theirs");
    await type(screen, "after ");
    await vi.waitFor(() => expect(server.disk).toBe("after theirs"), wait);
    await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
    await vi.waitFor(() => expect(server.disk).not.toBe("after theirs"), wait);
    expect(server.writes.at(-1)?.expectedVersion).toBe("version of after theirs");
    await expect.element(question(screen)).not.toBeInTheDocument();
  });

  it("is the shown page when a task is ticked in rendered markdown", async () => {
    localStorage.setItem("lecturn.renderMarkdown", "true");
    using _setting = {
      [Symbol.dispose]: () => localStorage.removeItem("lecturn.renderMarkdown"),
    };
    const h = await setup({ relativePath: "tasks.md" });
    server.disk = "- [ ] one\n";
    await using screen = await render(h.ui(h.panel()));
    await vi.waitFor(() => expect(screen.getByRole("checkbox").elements()).toHaveLength(1), wait);
    server.disk = "- [ ] zero\n- [ ] one\n";
    await userEvent.click(screen.getByRole("checkbox").first());
    await expect.element(question(screen), wait).toBeVisible();
    expect(server.disk).toBe("- [ ] zero\n- [ ] one\n");

    await userEvent.click(screen.getByRole("button", { name: LOAD }));
    await vi.waitFor(() => expect(screen.getByRole("checkbox").elements()).toHaveLength(2), wait);
    await userEvent.click(screen.getByRole("checkbox").first());
    await vi.waitFor(() => expect(server.disk).toBe("- [x] zero\n- [ ] one\n"), wait);
  });
});

describe("a save whose answer was lost", () => {
  /** "one old" reached the disk, but the editor never heard so. */
  async function loseAnswer() {
    const h = await setup();
    const screen = await render(h.ui(h.panel()));
    await editorShows(screen, "old");
    server.writeOutcome = "lost";
    await type(screen, "one ");
    await vi.waitFor(() => expect(server.disk).toBe("one old"), wait);
    server.writeOutcome = "answered";
    return { ...h, screen };
  }

  it("does not make the user's own text look like someone else's", async () => {
    const h = await loseAnswer();
    await using screen = h.screen;
    await type(screen, "two ");
    await vi.waitFor(() => expect(server.disk).toBe("two one old"), wait);
    expect(server.writes.at(-1)?.expectedVersion).toBe("version of one old");
    await expect.element(question(screen)).not.toBeInTheDocument();
  });

  it("is still recognized after a save that never left this device", async () => {
    const h = await loseAnswer();
    await using screen = h.screen;
    server.writeOutcome = "offline";
    await type(screen, "two ");
    await vi.waitFor(() => expect(server.writes).toHaveLength(2), wait);
    server.writeOutcome = "answered";
    await type(screen, "three ");
    await vi.waitFor(() => expect(server.disk).toBe("three two one old"), wait);
    await expect.element(question(screen)).not.toBeInTheDocument();
  });

  it("does not hide a change that someone else made after it", async () => {
    const h = await loseAnswer();
    await using screen = h.screen;
    server.disk = "theirs";
    await type(screen, "two ");
    await expect.element(question(screen), wait).toBeVisible();
    expect(server.disk).toBe("theirs");
  });
});

describe("a file that was deleted while it was edited", () => {
  it("is not overwritten when it came back with other text", async () => {
    const h = await openDeletedConflict();
    await using screen = h.screen;
    server.disk = "theirs";
    await userEvent.click(question(screen));
    await vi.waitFor(() => expect(writesTo(h.relativePath)).toHaveLength(2), wait);
    expect(server.disk).toBe("theirs");
    await expect.element(screen.getByText(CHANGED), wait).toBeVisible();

    await userEvent.click(question(screen));
    await vi.waitFor(() => expect(server.disk).toBe("mine old"), wait);
  });

  it("is not overwritten by later typing when bringing it back failed", async () => {
    const h = await openDeletedConflict();
    await using screen = h.screen;
    server.writeOutcome = "failed";
    await userEvent.click(question(screen));
    await vi.waitFor(() => expect(writesTo(h.relativePath)).toHaveLength(2), wait);
    server.writeOutcome = "answered";
    server.disk = "theirs";
    await type(screen, "more ");
    await saveOtherFile(screen, 1);
    expect(writesTo(h.relativePath)).toHaveLength(2);

    server.disk = "theirs";
    await userEvent.click(question(screen).first());
    await vi.waitFor(() => expect(writesTo(h.relativePath)).toHaveLength(3), wait);
    expect(server.disk).toBe("theirs");
  });

  it("is not overwritten by showing it again when a folder was in its place", async () => {
    const h = await openDeletedConflict();
    await using screen = h.screen;
    server.folder = true;
    await userEvent.click(question(screen));
    await vi.waitFor(() => expect(writesTo(h.relativePath)).toHaveLength(2), wait);
    // This time the version on disk is unknown.
    await userEvent.click(question(screen));
    await vi.waitFor(() => expect(writesTo(h.relativePath)).toHaveLength(3), wait);
    await expect.element(announcement(screen, NOT_SAVED), wait).toBeVisible();

    await screen.rerender(h.panels(null));
    await screen.rerender(h.panels(h.panel("mutation-1")));
    server.folder = false;
    server.disk = "theirs";
    await screen.rerender(h.panels(h.panel("mutation-2")));
    await editorShows(screen, "mine old");
    await saveOtherFile(screen, 1);
    expect(writesTo(h.relativePath)).toHaveLength(3);
    for (const write of writesTo(h.relativePath)) expect(write).toHaveProperty("expectedVersion");
    await expect.element(question(screen).first(), wait).toBeVisible();
  });

  it("comes back and goes on saving on a server that knows no versions", async () => {
    const h = await openDeletedConflict();
    await using screen = h.screen;
    server.knowsVersions = false;
    await userEvent.click(question(screen));
    await vi.waitFor(() => expect(server.disk).toBe("mine old"), wait);
    await expect.element(question(screen)).not.toBeInTheDocument();
    await type(screen, "more ");
    await vi.waitFor(() => expect(server.disk).toBe("more mine old"), wait);
  });

  it("comes back only when the user overwrites it", async () => {
    const h = await setup();
    await using screen = await render(h.ui(h.panel()));
    await editorShows(screen, "old");
    server.disk = null;
    await type(screen, "mine ");
    await expect.element(screen.getByText(DELETED), wait).toBeVisible();
    expect(server.disk).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: OVERWRITE }));
    await vi.waitFor(() => expect(server.disk).toBe("mine old"), wait);
    expect(server.writes.at(-1)?.expectedVersion).toBe(PROJECT_FILE_ABSENT_VERSION);
  });

  it("gives the focus back to the editor when it is overwritten by keyboard", async () => {
    const h = await setup();
    await using screen = await render(h.ui(h.panel()));
    await editorShows(screen, "old");
    server.disk = null;
    await type(screen, "mine ");
    const query = getProjectFileQueryAtom(environmentId, "/workspace", h.relativePath);
    await vi.waitFor(() => expect(appAtomRegistry.get(query)._tag).toBe("Failure"), wait);
    question(screen).element().focus();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(server.disk).toBe("mine old"), wait);
    await vi.waitFor(() => expect(document.activeElement?.localName).toBe("diffs-container"), wait);
  });

  it("is shown as missing, not with its old text, when it is loaded instead", async () => {
    const h = await setup();
    await using screen = await render(h.ui(h.panel()));
    await editorShows(screen, "old");
    server.disk = null;
    await type(screen, "mine ");
    await userEvent.click(screen.getByRole("button", { name: LOAD }), wait);
    await expect.element(screen.getByText(MISSING), wait).toBeVisible();
    expect(editors(screen)).toHaveLength(0);
    expect(server.disk).toBeNull();
  });

  it("is shown as missing when a lecturn.json is loaded instead", async () => {
    const h = await setup({ relativePath: "lecturn.json" });
    await using screen = await render(h.ui(h.panel()));
    await editorShows(screen, "old");
    server.disk = null;
    await type(screen, "mine ");
    await userEvent.click(screen.getByRole("button", { name: LOAD }), wait);
    await expect.element(screen.getByText("'lecturn.json' does not exist."), wait).toBeVisible();
    expect(server.disk).toBeNull();
  });
});

describe("saving an unchanged file", () => {
  it("bases a second save on the first, also when typed while the first was out", async () => {
    const h = await setup();
    await using screen = await render(h.ui(h.panel()));
    await editorShows(screen, "old");
    const writes = hold();
    server.writesHeld = writes.held;
    await type(screen, "one ");
    await vi.waitFor(() => expect(server.writes).toHaveLength(1), wait);
    await type(screen, "two ");
    writes.release();

    await vi.waitFor(() => expect(server.disk).toBe("two one old"), wait);
    expect(server.writes.map((write) => write.expectedVersion)).toEqual([
      "version of old",
      "version of one old",
    ]);
    await expect.element(screen.getByText(CHANGED)).not.toBeInTheDocument();
  });

  it("saves without a check on a server that knows no versions", async () => {
    const h = await setup({ knowsVersions: false });
    await using screen = await render(h.ui(h.panel()));
    await editorShows(screen, "old");
    await type(screen, "mine ");
    await vi.waitFor(() => expect(server.disk).toBe("mine old"), wait);
    expect(server.writes[0]).not.toHaveProperty("expectedVersion");
  });
});

describe("opening a file that another part of the app keeps loaded", () => {
  it("shows what is on disk now", async () => {
    const h = await setup();
    const query = getProjectFileQueryAtom(environmentId, "/workspace", h.relativePath);
    const release = appAtomRegistry.mount(query);
    using _held = { [Symbol.dispose]: release };
    await vi.waitFor(() => expect(appAtomRegistry.get(query)._tag).toBe("Success"), wait);
    server.disk = "theirs";
    await using screen = await render(h.ui(h.panel()));
    await editorShows(screen, "theirs");
  });
});
