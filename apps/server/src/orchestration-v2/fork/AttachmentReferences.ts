/**
 * Lecturn: deleting a thread removes only attachment files no live thread shows. Run-less fork
 * copies are counted here per id. A native fork reads the source's rows: while one is live, even
 * via deleted forks, all the source's files stay, or with the erase setting on only those it shows,
 * which ProjectionStore answers. Checked after the deletion commits, so the last sharer removes.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { erasableDeletions, isErasableDeletion } from "../../persistence/oldDeletedThreads.ts";

const encodeIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

/** The ids among `attachmentIds` that deleting `threadId` leaves for another, non-deleted thread. */
export const listAttachmentIdsReferencedElsewhere = Effect.fn(
  "orchestrationV2.listAttachmentIdsReferencedElsewhere",
)(function* (input: { readonly threadId: string; readonly attachmentIds: ReadonlyArray<string> }) {
  if (input.attachmentIds.length === 0) return new Set<string>();
  const sql = yield* SqlClient.SqlClient;
  const liveForkDescendants = yield* sql<{ readonly deleted_at: string }>`
    WITH RECURSIVE descendant(thread_id, deleted_at) AS (
      SELECT thread_id, deleted_at
      FROM orchestration_v2_projection_threads
      WHERE json_extract(payload_json, '$.forkedFrom.type') = 'run'
        AND json_extract(payload_json, '$.forkedFrom.threadId') = ${input.threadId}
      UNION
      SELECT child.thread_id, child.deleted_at
      FROM orchestration_v2_projection_threads AS child
      JOIN descendant
        ON json_extract(child.payload_json, '$.forkedFrom.threadId') = descendant.thread_id
      WHERE json_extract(child.payload_json, '$.forkedFrom.type') = 'run'
    )
    SELECT source.deleted_at
    FROM descendant
    JOIN orchestration_v2_projection_threads AS source ON source.thread_id = ${input.threadId}
    WHERE descendant.deleted_at IS NULL AND descendant.thread_id <> ${input.threadId}
      AND source.deleted_at IS NOT NULL
    LIMIT 1
  `;
  const [heldByFork] = liveForkDescendants;
  if (
    heldByFork !== undefined &&
    !isErasableDeletion(yield* erasableDeletions(), heldByFork.deleted_at)
  ) {
    return new Set(input.attachmentIds);
  }
  const wanted = encodeIds(Array.from(new Set(input.attachmentIds)));
  // instr() is a cheap pre-filter so only candidate rows are parsed as JSON.
  // V1-migrated threads whose transcript is not hydrated yet still hold their
  // messages in the legacy table only.
  const rows = yield* sql<{ readonly id: string }>`
    WITH wanted(id) AS (SELECT value FROM json_each(${wanted}))
    SELECT DISTINCT wanted.id AS id
    FROM orchestration_v2_projection_messages AS message
    JOIN orchestration_v2_projection_threads AS thread
      ON thread.thread_id = message.thread_id AND thread.deleted_at IS NULL
    JOIN json_each(message.payload_json, '$.attachments') AS attachment
    JOIN wanted ON wanted.id = json_extract(
      CASE WHEN attachment.type = 'object' THEN attachment.value END, '$.id'
    )
    WHERE message.thread_id <> ${input.threadId}
      AND EXISTS (SELECT 1 FROM wanted AS probe WHERE instr(message.payload_json, probe.id) > 0)
    UNION
    SELECT wanted.id AS id
    FROM projection_thread_messages AS legacy
    JOIN orchestration_v2_legacy_imports AS legacy_import
      ON legacy_import.thread_id = legacy.thread_id
      AND legacy_import.transcript_imported_at IS NULL
    JOIN orchestration_v2_projection_threads AS thread
      ON thread.thread_id = legacy.thread_id AND thread.deleted_at IS NULL
    JOIN json_each(
      CASE WHEN json_valid(legacy.attachments_json) THEN legacy.attachments_json ELSE '[]' END
    ) AS attachment
    JOIN wanted ON wanted.id = json_extract(
      CASE WHEN attachment.type = 'object' THEN attachment.value END, '$.id'
    )
    WHERE legacy.thread_id <> ${input.threadId}
      AND EXISTS (SELECT 1 FROM wanted AS probe WHERE instr(legacy.attachments_json, probe.id) > 0)
  `;
  return new Set(rows.map((row) => row.id));
});
