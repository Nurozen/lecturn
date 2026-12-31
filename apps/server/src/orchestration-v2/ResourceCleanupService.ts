import { ThreadId } from "@lecturn/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { resolveAttachmentRelativePath } from "../attachmentPaths.ts";
import { parseAttachmentFileExtension, resolveAttachmentPathById } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import * as DeviceService from "../device/DeviceService.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import { listAttachmentIdsReferencedElsewhere } from "./fork/AttachmentReferences.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

export class ResourceCleanupError extends Schema.TaggedError<ResourceCleanupError>()(
  "ResourceCleanupError",
  {
    operation: Schema.Literals(["terminal", "preview", "device", "attachment", "scheduled-tasks"]),
    threadId: Schema.optional(Schema.String),
    attachmentId: Schema.optional(Schema.String),
    cause: Schema.Defect(),
  },
) {}

export class ResourceCleanupService extends Context.Reference<{
  readonly cleanupScheduledTasks: (threadId: ThreadId) => Effect.Effect<void, ResourceCleanupError>;
  readonly cleanupTerminals: (threadId: string) => Effect.Effect<void, ResourceCleanupError>;
  readonly cleanupPreviews: (threadId: string) => Effect.Effect<void, ResourceCleanupError>;
  /** Releases the thread's device claims, as `device_close` does; the devices stay booted. */
  readonly cleanupDevices: (threadId: ThreadId) => Effect.Effect<void, ResourceCleanupError>;
  /** Lecturn: `threadId` is the deleted thread; ids other live threads still reference are kept. */
  readonly cleanupAttachments: (
    attachmentIds: ReadonlyArray<string>,
    threadId: string,
  ) => Effect.Effect<void, ResourceCleanupError>;
}>("lecturn/orchestration-v2/ResourceCleanupService", {
  defaultValue: () => ({
    cleanupScheduledTasks: () => Effect.void,
    cleanupTerminals: () => Effect.void,
    cleanupPreviews: () => Effect.void,
    cleanupDevices: () => Effect.void,
    cleanupAttachments: () => Effect.void,
  }),
}) {}

export const layer = Layer.effect(
  ResourceCleanupService,
  Effect.gen(function* () {
    const terminals = yield* TerminalManager.TerminalManager;
    const previews = yield* PreviewManager.PreviewManager;
    const devices = yield* DeviceService.DeviceService;
    const fileSystem = yield* FileSystem.FileSystem;
    const config = yield* ServerConfig.ServerConfig;
    const sql = yield* SqlClient.SqlClient;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    // Lecturn: a cleanup planned by an older version lists files a live native fork still shows.
    const shownByLiveFork = Effect.fn("ResourceCleanupService.shownByLiveFork")(function* (
      threadId: ThreadId,
    ) {
      const all = yield* projections.getThreadAttachmentIds(threadId, {
        includeShownByLiveFork: true,
      });
      if (all.length === 0) return new Set<string>();
      const removable = new Set(yield* projections.getThreadAttachmentIds(threadId));
      return new Set(all.filter((id) => !removable.has(id)));
    });
    const removeAttachments = (attachmentIds: ReadonlyArray<string>) =>
      Effect.forEach(
        attachmentIds,
        (attachmentId) => {
          const extension = parseAttachmentFileExtension(attachmentId);
          const path =
            resolveAttachmentPathById({
              attachmentsDir: config.attachmentsDir,
              attachmentId,
            }) ??
            (extension
              ? resolveAttachmentRelativePath({
                  attachmentsDir: config.attachmentsDir,
                  relativePath: `${attachmentId}.${extension}`,
                })
              : null);
          return path === null
            ? Effect.void
            : fileSystem.remove(path, { force: true }).pipe(
                Effect.andThen(fileSystem.remove(`${path}.txt`, { force: true })),
                Effect.mapError(
                  (cause) =>
                    new ResourceCleanupError({ operation: "attachment", attachmentId, cause }),
                ),
              );
        },
        { discard: true, concurrency: 4 },
      );
    const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
    return {
      cleanupScheduledTasks: Effect.fn("ResourceCleanupService.cleanupScheduledTasks")(function (
        threadId: ThreadId,
      ) {
        return scheduledTasks
          .deleteForThread(threadId)
          .pipe(
            Effect.mapError(
              (cause) =>
                new ResourceCleanupError({ operation: "scheduled-tasks", threadId, cause }),
            ),
          );
      }),
      cleanupTerminals: Effect.fn("ResourceCleanupService.cleanupTerminals")(function (
        threadId: string,
      ) {
        return terminals
          .close({ threadId, deleteHistory: true })
          .pipe(
            Effect.mapError(
              (cause) => new ResourceCleanupError({ operation: "terminal", threadId, cause }),
            ),
          );
      }),
      cleanupPreviews: Effect.fn("ResourceCleanupService.cleanupPreviews")(function (
        threadId: string,
      ) {
        return previews
          .close({ threadId: ThreadId.make(threadId) })
          .pipe(
            Effect.mapError(
              (cause) => new ResourceCleanupError({ operation: "preview", threadId, cause }),
            ),
          );
      }),
      cleanupDevices: Effect.fn("ResourceCleanupService.cleanupDevices")(function* (
        threadId: ThreadId,
      ) {
        // One close per session, so a reconnecting host does not keep the other hosts' claims.
        const sessions = yield* devices.sessionsForThread(threadId);
        const [, failures] = yield* Effect.partition(
          sessions,
          (session) =>
            devices.close({ threadId, hostId: session.hostId, deviceId: session.deviceId }),
          { concurrency: 1 },
        );
        const [failure] = failures;
        if (failure !== undefined)
          return yield* new ResourceCleanupError({ operation: "device", threadId, cause: failure });
      }),
      cleanupAttachments: Effect.fn("ResourceCleanupService.cleanupAttachments")(function (
        attachmentIds: ReadonlyArray<string>,
        threadId: string,
      ) {
        return Effect.all([
          listAttachmentIdsReferencedElsewhere({ threadId, attachmentIds }).pipe(
            Effect.provideService(SqlClient.SqlClient, sql),
          ),
          shownByLiveFork(ThreadId.make(threadId)),
        ]).pipe(
          Effect.mapError(
            (cause) => new ResourceCleanupError({ operation: "attachment", threadId, cause }),
          ),
          Effect.flatMap(([copied, shown]) =>
            removeAttachments(attachmentIds.filter((id) => !copied.has(id) && !shown.has(id))),
          ),
        );
      }),
    };
  }),
);
