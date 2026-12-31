import { expect, it } from "@effect/vitest";
import { AppId, ProjectId, SquireId, ThreadId } from "@lecturn/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { isWithheldFromOutside } from "./outsideClientThreads.ts";

const own = ProjectId.make("project:own");
const app = ProjectId.make("project:app");
const unknown = ProjectId.make("project:unknown");
const root = ThreadId.make("thread:root");

const layerProjects = Layer.mock(ProjectStore.ProjectStoreV2)({
  get: (projectId) =>
    Effect.succeed(
      projectId === unknown
        ? Option.none()
        : Option.some({
            projectId,
            ...(projectId === app && {
              appBinding: { appId: AppId.make("dev.fixture"), workspaceRoot: "/work/app" },
            }),
          } as unknown as ProjectStore.ProjectRow),
    ),
});

type Root = Effect.Success<ReturnType<Parameters<typeof isWithheldFromOutside>[1]>>;

const withheld = (projectId: ProjectId, options: { readonly root?: Root } = {}) =>
  isWithheldFromOutside(
    {
      id: "root" in options ? ThreadId.make("thread:child") : root,
      projectId,
      lineage: { rootThreadId: root },
    },
    () => Effect.succeed(options.root ?? null),
  ).pipe(Effect.provide(layerProjects));

it.effect("tells outside clients of the owner's own threads", () =>
  Effect.gen(function* () {
    expect(yield* withheld(own)).toBe(false);
    expect(yield* withheld(own, { root: { projectId: own } })).toBe(false);
  }),
);

it.effect("keeps back a thread whose project or root thread is not found", () =>
  Effect.gen(function* () {
    expect(yield* withheld(unknown)).toBe(true);
    expect(yield* withheld(own, { root: null })).toBe(true);
    expect(yield* withheld(own, { root: { projectId: unknown } })).toBe(true);
  }),
);

it.effect("keeps back a thread under one of Squire's or a connected app's", () =>
  Effect.gen(function* () {
    const squire = { squireId: SquireId.make("squire:lead"), role: "home" } as const;
    expect(yield* withheld(own, { root: { projectId: own, squire } })).toBe(true);
    expect(yield* withheld(own, { root: { projectId: app } })).toBe(true);
  }),
);
