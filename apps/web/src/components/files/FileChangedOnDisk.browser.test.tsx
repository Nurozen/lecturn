import "~/index.css";
import {
  EnvironmentId,
  ProjectReadFileError,
  ProjectWriteFileError,
  ThreadId,
  WS_METHODS,
  type AuthSessionState,
  type ProjectReadFileInput,
  type ProjectReadFileResult,
  type ProjectWriteFileInput,
} from "@lecturn/contracts";
import { DEFAULT_THEMES, preloadHighlighter } from "@pierre/diffs";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render, type Screen } from "../../../test/render";

/** The server's side: one file on disk, and answers that a test can hold back. */
const server = vi.hoisted(() => ({
  disk: null as string | null,
  knowsVersions: true,
  readsFail: false,
  readsHeld: null as Promise<void> | null,
  writesHeld: null as Promise<void> | null,
  writes: [] as Array<ProjectWriteFileInput>,
}));
const versionOf = (contents: string | null) =>
  contents === null || !server.knowsVersions ? undefined : `version of ${contents}`;

async function readFile(input: ProjectReadFileInput): Promise<ProjectReadFileResult> {
  const contents = server.disk;
  await server.readsHeld;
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
  if (
    server.knowsVersions &&
    input.expectedVersion !== undefined &&
    input.expectedVersion !== versionOf(server.disk) &&
    input.contents !== server.disk
  ) {
    return AsyncResult.failure(
      Cause.fail(
        new ProjectWriteFileError({
          cwd: input.cwd,
          relativePath: input.relativePath,
          failure: "file_changed",
          currentVersion: versionOf(server.disk),
        }),
      ),
    );
  }
  server.disk = input.contents;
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

import { toastManager } from "~/components/ui/toast";
import { AppAtomRegistryProvider, appAtomRegistry } from "~/rpc/atomRegistry";
import FilePreviewPanel from "./FilePreviewPanel";
import { getProjectFileQueryAtom } from "./projectFilesQueryState";

const environmentId = EnvironmentId.make("file-changed-on-disk");
const threadRef = { environmentId, threadId: ThreadId.make("thread") };
const wait = { timeout: 5_000 };
const CHANGED = "The file changed on disk while you were editing. Your changes are not saved.";
const LOAD = "Load the file and drop my changes";
const OVERWRITE = "Overwrite the file";
const MISSING = "The file could not be accessed or read. It may be missing or inaccessible.";

let files = 0;
async function setup(
  options: { readonly knowsVersions?: boolean; readonly relativePath?: string } = {},
) {
  localStorage.setItem("lecturn.fileExplorerOpen", "false");
  await preloadHighlighter({ themes: Object.values(DEFAULT_THEMES), langs: ["typescript"] });
  server.disk = "old";
  server.knowsVersions = options.knowsVersions ?? true;
  server.readsFail = false;
  server.readsHeld = null;
  server.writesHeld = null;
  server.writes = [];
  // Drafts and cached reads outlive a test, so each one edits its own file.
  const relativePath = options.relativePath ?? `file-${++files}.ts`;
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
        onPendingChange={vi.fn()}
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
    () => expect(server.writes.map((write) => write.relativePath)).toContain("other.ts"),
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
      h.ui([<div key={0}>{h.panel()}</div>, <div key={1}>{h.panel(null, "other.ts")}</div>]),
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
    await screen.rerender(h.ui(h.panel(null, "other.ts")));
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
    await screen.rerender(h.ui(h.panel(null, "other.ts")));
    await saveOtherFile(screen);
    expect(server.writes.filter((write) => write.relativePath === h.relativePath)).toHaveLength(1);
  });
});

describe("a file that was deleted while it was edited", () => {
  it("comes back only when the user overwrites it", async () => {
    const h = await setup();
    await using screen = await render(h.ui(h.panel()));
    await editorShows(screen, "old");
    server.disk = null;
    await type(screen, "mine ");
    await expect.element(screen.getByText(CHANGED), wait).toBeVisible();
    expect(server.disk).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: OVERWRITE }));
    await vi.waitFor(() => expect(server.disk).toBe("mine old"), wait);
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
