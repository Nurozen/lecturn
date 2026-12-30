import { assert, it } from "@effect/vitest";
import {
  AppId,
  type ApplicationProjectEvent,
  EventId,
  ProjectId,
  ProviderInstanceId,
} from "@lecturn/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectStore from "./ProjectStore.ts";

const at = "2026-10-25T00:00:00.000Z";
let sequence = 100;
const created = (
  projectId: ProjectId,
  workspaceRoot: string,
  appBinding?: { readonly appId: AppId; readonly workspaceRoot: string },
): ApplicationProjectEvent => ({
  sequence: ++sequence,
  eventId: EventId.make(`event-created-${projectId}`),
  aggregateKind: "project",
  aggregateId: projectId,
  occurredAt: at,
  commandId: null,
  causationEventId: null,
  correlationId: null,
  metadata: {},
  type: "project.created",
  payload: {
    projectId,
    title: "Project",
    workspaceRoot,
    defaultModelSelection: null,
    scripts: [],
    createdAt: at,
    updatedAt: at,
    ...(appBinding === undefined ? {} : { appBinding }),
  },
});

it.layer(ProjectStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)))(
  "ProjectStoreV2",
  (it) => {
    it.effect("stores a model selection without options as JSON without an options key", () =>
      Effect.gen(function* () {
        const projects = yield* ProjectStore.ProjectStoreV2;
        const sql = yield* SqlClient.SqlClient;
        const projectId = ProjectId.make("project-null-options");
        const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };
        yield* projects.apply({
          sequence: 1,
          eventId: EventId.make("event-null-options"),
          aggregateKind: "project",
          aggregateId: projectId,
          occurredAt: "2026-03-24T00:00:00.000Z",
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          type: "project.created",
          payload: {
            projectId,
            title: "Null options project",
            workspaceRoot: "/tmp/project-null-options",
            defaultModelSelection: modelSelection,
            scripts: [],
            createdAt: "2026-03-24T00:00:00.000Z",
            updatedAt: "2026-03-24T00:00:00.000Z",
          },
        });

        const rows = yield* sql<{ readonly defaultModelSelection: string | null }>`
          SELECT default_model_selection_json AS "defaultModelSelection"
          FROM projection_projects
          WHERE project_id = ${projectId}
        `;
        assert.strictEqual(rows[0]?.defaultModelSelection, JSON.stringify(modelSelection));
        const project = Option.getOrNull(yield* projects.get(projectId));
        assert.deepStrictEqual(project?.defaultModelSelection, modelSelection);
        // Events from before tracked folders have no list.
        assert.deepStrictEqual(project?.trackedFolders, []);
      }),
    );

    it.effect("keeps app projects out of workspace-root lookups and in their own", () =>
      Effect.gen(function* () {
        const projects = yield* ProjectStore.ProjectStoreV2;
        const app = AppId.make("dev.rocketwright");
        const normalId = ProjectId.make("project-normal-shared");
        const appId = ProjectId.make("project-app-shared");
        const binding = { appId: app, workspaceRoot: "/tmp/shared/" };
        // The app project is created first so a lookup cannot win by row order.
        yield* projects.apply(created(appId, "/tmp/shared", binding));
        yield* projects.apply(created(normalId, "/tmp/shared"));

        const owner = yield* projects.findActiveByWorkspaceRoot("/tmp/shared");
        assert.strictEqual(Option.getOrThrow(owner).projectId, normalId);
        const appProject = yield* projects.findActiveByAppWorkspace(app, "/tmp/shared/");
        assert.strictEqual(Option.getOrThrow(appProject).projectId, appId);
        assert.isTrue(Option.isNone(yield* projects.findActiveByAppWorkspace(app, "/tmp/shared")));
        assert.isTrue(
          Option.isNone(
            yield* projects.findActiveByAppWorkspace(AppId.make("dev.other"), "/tmp/shared/"),
          ),
        );

        assert.deepStrictEqual(
          Option.getOrThrow(yield* projects.getShell(appId)).appBinding,
          binding,
        );
        assert.isFalse("appBinding" in Option.getOrThrow(yield* projects.getShell(normalId)));
      }),
    );

    it.effect("keeps appBinding through updates, deletion and a replay", () =>
      Effect.gen(function* () {
        const projects = yield* ProjectStore.ProjectStoreV2;
        const sql = yield* SqlClient.SqlClient;
        const app = AppId.make("dev.rocketwright");
        const projectId = ProjectId.make("project-app-updated");
        const binding = { appId: app, workspaceRoot: "/tmp/updated" };
        const creation = created(projectId, "/tmp/updated", binding);
        const update: ApplicationProjectEvent = {
          ...creation,
          sequence: ++sequence,
          eventId: EventId.make("event-app-updated"),
          type: "project.meta-updated",
          payload: { projectId, title: "Renamed", autoPull: true, updatedAt: at },
        };
        yield* projects.apply(creation);
        yield* projects.apply(update);
        assert.deepStrictEqual(
          Option.getOrThrow(yield* projects.get(projectId)).appBinding,
          binding,
        );

        yield* sql`DELETE FROM projection_projects WHERE project_id = ${projectId}`;
        yield* projects.apply(creation);
        yield* projects.apply(update);
        const replayed = Option.getOrThrow(yield* projects.get(projectId));
        assert.strictEqual(replayed.title, "Renamed");
        assert.deepStrictEqual(replayed.appBinding, binding);

        yield* projects.apply({
          ...creation,
          sequence: ++sequence,
          eventId: EventId.make("event-app-deleted"),
          type: "project.deleted",
          payload: { projectId, workspaceRoot: "/tmp/updated", deletedAt: at },
        });
        assert.isTrue(Option.isNone(yield* projects.findActiveByAppWorkspace(app, "/tmp/updated")));
        assert.deepStrictEqual(
          Option.getOrThrow(yield* projects.get(projectId, { includeDeleted: true })).appBinding,
          binding,
        );
      }),
    );

    it.effect("keeps pin and archive times and tracked folders across later updates", () =>
      Effect.gen(function* () {
        const projects = yield* ProjectStore.ProjectStoreV2;
        const projectId = ProjectId.make("project-organized");
        const at = "2026-03-24T00:00:00.000Z";
        const event = { aggregateKind: "project", aggregateId: projectId, occurredAt: at } as const;
        const meta = { commandId: null, causationEventId: null, correlationId: null, metadata: {} };
        const trackedFolders = [{ path: "/tmp/project-shared", name: "Shared" }];
        yield* projects.apply({
          ...event,
          ...meta,
          sequence: 1,
          eventId: EventId.make("event-organized-created"),
          type: "project.created",
          payload: {
            projectId,
            title: "Organized",
            workspaceRoot: "/tmp/project-organized",
            defaultModelSelection: null,
            scripts: [],
            createdAt: at,
            updatedAt: at,
          },
        });
        yield* projects.apply({
          ...event,
          ...meta,
          sequence: 2,
          eventId: EventId.make("event-organized-pinned"),
          type: "project.meta-updated",
          payload: { projectId, pinnedAt: at, archivedAt: at, trackedFolders, updatedAt: at },
        });
        yield* projects.apply({
          ...event,
          ...meta,
          sequence: 3,
          eventId: EventId.make("event-organized-renamed"),
          type: "project.meta-updated",
          payload: { projectId, title: "Renamed", updatedAt: at },
        });
        const project = Option.getOrNull(yield* projects.get(projectId));
        assert.strictEqual(project?.pinnedAt, at);
        assert.strictEqual(project?.archivedAt, at);
        assert.deepStrictEqual(project?.trackedFolders, trackedFolders);
      }),
    );

    it.effect("marks a project's title as custom only once it is renamed", () =>
      Effect.gen(function* () {
        const projects = yield* ProjectStore.ProjectStoreV2;
        const projectId = ProjectId.make("project-renamed");
        const event = {
          aggregateKind: "project",
          aggregateId: projectId,
          occurredAt: "2026-03-24T00:00:00.000Z",
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
        } as const;
        const hasCustomTitle = () =>
          projects
            .getShell(projectId)
            .pipe(Effect.map((shell) => Option.getOrNull(shell)?.hasCustomTitle));
        yield* projects.apply({
          ...event,
          sequence: 1,
          eventId: EventId.make("event-renamed-created"),
          type: "project.created",
          payload: {
            projectId,
            title: "repo",
            workspaceRoot: "/tmp/repo",
            defaultModelSelection: null,
            scripts: [],
            createdAt: "2026-03-24T00:00:00.000Z",
            updatedAt: "2026-03-24T00:00:00.000Z",
          },
        });
        assert.strictEqual(yield* hasCustomTitle(), false);
        yield* projects.apply({
          ...event,
          sequence: 2,
          eventId: EventId.make("event-renamed-title"),
          type: "project.meta-updated",
          payload: { projectId, title: "custom repo", updatedAt: "2026-03-24T00:00:02.000Z" },
        });
        assert.strictEqual(yield* hasCustomTitle(), true);
        yield* projects.apply({
          ...event,
          sequence: 3,
          eventId: EventId.make("migration:39:project:project-renamed:baseline"),
          type: "project.created",
          payload: {
            projectId,
            title: "repo",
            workspaceRoot: "/tmp/repo",
            defaultModelSelection: null,
            scripts: [],
            createdAt: "2026-03-24T00:00:00.000Z",
            updatedAt: "2026-03-24T00:00:03.000Z",
          },
        });
        assert.strictEqual(yield* hasCustomTitle(), true);
        assert.strictEqual(
          Option.getOrNull(yield* projects.getShell(projectId))?.title,
          "custom repo",
        );
      }),
    );
  },
);
