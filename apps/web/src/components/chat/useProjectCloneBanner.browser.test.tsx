import { EnvironmentId, ProjectId } from "@lecturn/contracts";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  operate: true,
  clone: null as { phase: string } | null,
  toasts: [] as Array<{
    title: string;
    actionProps?: unknown;
    data?: { secondaryActionProps?: unknown };
  }>,
}));

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (() => state.operate) as never,
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({ environments: [{ environmentId: "local" }] })) as never,
}));
vi.mock(import("../../state/projectClones"), async (original) => ({
  ...(await original()),
  useProjectClone: (() => state.clone) as never,
  useEnvironmentProjectClones: (() => [state.clone]) as never,
}));
vi.mock(import("../../state/sourceControl"), async (original) => {
  const actual = await original();
  const permissionAtom = () => Atom.make(() => state.operate);
  const { cancelProjectClone, retryProjectClone } = actual.sourceControlEnvironment;
  return {
    ...actual,
    sourceControlEnvironment: {
      ...actual.sourceControlEnvironment,
      cancelProjectClone: { ...cancelProjectClone, permissionAtom },
      retryProjectClone: { ...retryProjectClone, permissionAtom },
    } as never,
  };
});
vi.mock(import("../../hooks/useHandleNewThread"), async (original) => ({
  ...(await original()),
  useNewThreadHandler: (() => async () => undefined) as never,
}));
vi.mock(import("../ui/toast"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    toastManager: {
      ...actual.toastManager,
      add: (toast: (typeof state.toasts)[number]) => {
        state.toasts.push(toast);
        return "toast";
      },
      close: () => undefined,
    } as never,
  };
});

import { render } from "../../../test/render";
import { ProjectCloneToastCoordinator } from "../ProjectCloneToastCoordinator";
import { useProjectCloneBanner } from "./useProjectCloneBanner";

const projectRef = {
  environmentId: EnvironmentId.make("local"),
  projectId: ProjectId.make("project"),
};

function Banner() {
  const { projectCloneBannerItem } = useProjectCloneBanner(projectRef);
  return (
    <div>
      {projectCloneBannerItem?.title}
      {projectCloneBannerItem?.actions}
    </div>
  );
}

it.each([
  { phase: "running", title: "Cloning repo", buttons: ["Cancel"], toastActions: 1 },
  {
    phase: "failed",
    title: "Failed to clone repo",
    buttons: ["Remove project", "Retry"],
    toastActions: 2,
  },
])("shows a viewer a $phase clone without its actions", async (expected) => {
  for (const operate of [true, false]) {
    state.operate = operate;
    state.toasts = [];
    state.clone = {
      projectId: projectRef.projectId,
      remoteUrl: "https://github.com/owner/repo.git",
      destinationPath: "/work/repo",
      phase: expected.phase,
      stage: "receiving",
      percent: 10,
      detail: null,
      error: null,
      startedAt: "2026-12-01T00:00:00.000Z",
      endedAt: null,
    } as never;
    await using screen = await render(
      <>
        <Banner />
        <ProjectCloneToastCoordinator />
      </>,
    );
    expect(screen.container.textContent).toContain(expected.title);
    const buttons = [...screen.container.querySelectorAll("button")].map(
      (button) => button.textContent,
    );
    expect(buttons).toEqual(operate ? expected.buttons : []);
    const [toast] = state.toasts;
    expect(toast?.title).toBe(expected.title);
    expect([toast?.actionProps, toast?.data?.secondaryActionProps].filter(Boolean)).toHaveLength(
      operate ? expected.toastActions : 0,
    );
  }
});
