/**
 * What a deleted thread leaves in Lecturn's own tables: Contextual, evaluations and Squire text.
 * Saved notes, decisions and their evidence stay; the user guide promises that.
 */
import type * as SqlClient from "effect/sql/SqlClient";
import type * as Statement from "effect/sql/Statement";

import { PENDING_ROUTING_JSON } from "../../squire/SquireRoomStore.ts";

/**
 * Thread fields a deleted thread's row and its kept events lose. The Squire marker, `copiedFrom`,
 * branch, worktree and pull request links stay: cleanup and later readers still use them.
 */
export const DELETED_THREAD_PAYLOAD_PATHS = [
  "$.guestShare",
  "$.opens",
  "$.tags",
  "$.appData",
  "$.appSubtitle",
  "$.rollbackFailure",
  "$.lastTitleRegeneration",
] as const;

/** The imported session's title is the thread's own; the rest of its origin stays. */
export const DELETED_THREAD_IMPORT_TITLE_PATH = "$.importedFrom.title";

/** One kind of leftover: `rows` selects `row_id` and `thread_id` of every row that still has text. */
export interface ForkContent {
  readonly table: string;
  readonly rows: Statement.Fragment;
  /** Blanks the text and keeps the row; without it the row is deleted. */
  readonly clear?: Statement.Fragment;
}

const SETTLED_JOB = "('committed', 'no_match', 'canceled')";
const SETTLED_CARD = "('resolved', 'executed', 'dismissed', 'outdated')";
const SETTLED_EVENT = "('delivered', 'dropped')";

/**
 * In purge order: a row goes after the rows that find their thread through it.
 * `squireReadThrough` is the last event an active Squire has read: null when none reads, undefined
 * when the caller cannot tell, as the runtime's own purge. The storage sweep can, and ends the work.
 */
export const forkContent = (
  sql: SqlClient.SqlClient,
  squireReadThrough: number | null | undefined,
): ReadonlyArray<ForkContent> => {
  const byThread = (table: string): ForkContent => ({
    table,
    rows: sql`SELECT rowid AS row_id, thread_id FROM ${sql(table)}`,
  });
  // Every thread a stored JSON value names, as `named.atom`.
  const named = (column: string) => {
    const json = sql.literal(column);
    return sql`json_tree(CASE WHEN json_valid(${json}) THEN ${json} ELSE 'null' END) AS named`;
  };
  // A live card waits for the reactor, which settles it and tells the Lead; then the sweep takes it.
  const reactorIsDone =
    squireReadThrough === null
      ? sql`1 = 1`
      : squireReadThrough === undefined
        ? sql`1 = 0`
        : sql`${squireReadThrough} >= COALESCE((
          SELECT MIN(sequence) FROM orchestration_events
          WHERE aggregate_kind = 'thread' AND stream_id = card.target_thread_id
            AND event_type = 'thread.deleted'
        ), 0)`;
  const cards = sql`
    SELECT card.rowid AS row_id, card.id AS card_id, card.target_thread_id AS thread_id
    FROM squire_card AS card
    WHERE card.target_thread_id IS NOT NULL
      AND (card.status IN ${sql.literal(SETTLED_CARD)} OR ${reactorIsDone})
    UNION
    SELECT card.rowid, card.id, named.atom
    FROM squire_card AS card, ${named("card.payload_json")}
    WHERE card.status IN ${sql.literal(SETTLED_CARD)} AND named.type = 'text'
  `;
  return [
    byThread("agent_feedback"),
    {
      table: "contextual_display_summaries",
      rows: sql`
        SELECT summary.rowid AS row_id, packet.thread_id
        FROM contextual_display_summaries AS summary
        JOIN contextual_packets AS packet ON packet.id = summary.packet_id
      `,
    },
    {
      // Candidates name their preparation. The rest is a cache keyed by hashes, so the ones written
      // while a preparation of the thread ran go; at worst one is worked out again.
      table: "contextual_evaluations",
      rows: sql`
        SELECT evaluation.rowid AS row_id, preparation.thread_id
        FROM contextual_evaluations AS evaluation
        JOIN contextual_preparations AS preparation ON CASE
          WHEN evaluation.fingerprint LIKE 'candidate:%'
            THEN evaluation.fingerprint LIKE 'candidate:' || preparation.id || ':%'
          ELSE evaluation.updated_at BETWEEN preparation.created_at AND preparation.updated_at
        END
      `,
    },
    byThread("contextual_packets"),
    byThread("contextual_receipts"),
    byThread("contextual_conflicts"),
    byThread("contextual_turn_queue"),
    byThread("contextual_preparations"),
    {
      table: "decision_evaluations",
      rows: sql`
        SELECT evaluation.rowid AS row_id, job.thread_id
        FROM decision_jobs AS job,
          json_each(job.stage_json, '$.evaluationRequestIds') AS requested
        JOIN decision_evaluations AS evaluation
          ON evaluation.fingerprint = requested.key AND evaluation.project_id = job.project_id
        WHERE job.state IN ${sql.literal(SETTLED_JOB)}
      `,
    },
    {
      // The job stays, because it is what stops the same source from being read again.
      table: "decision_jobs",
      rows: sql`
        SELECT rowid AS row_id, thread_id FROM decision_jobs
        WHERE state IN ${sql.literal(SETTLED_JOB)} AND stage_json <> '{}'
      `,
      clear: sql`stage_json = '{}'`,
    },
    {
      table: "squire_event",
      rows: sql`
        SELECT rowid AS row_id, thread_id FROM squire_event WHERE thread_id IS NOT NULL
        UNION
        SELECT event.rowid, named.atom
        FROM squire_event AS event, ${named("event.payload_json")}
        WHERE named.type = 'text' AND (
          event.status IN ${sql.literal(SETTLED_EVENT)}
          -- With no Squire reading, an item about the thread would wait for good.
          OR (${squireReadThrough === null ? sql`1 = 1` : sql`1 = 0`} AND named.key = 'targetThreadId')
        )
      `,
    },
    byThread("squire_summary"),
    {
      // The row stays: undo, budgets and repeated tool calls look it up by key.
      table: "squire_action_log",
      rows: sql`
        SELECT rowid AS row_id, thread_id FROM squire_action_log
        WHERE thread_id IS NOT NULL AND data_json <> '{}'
        UNION
        SELECT log.rowid, settled.thread_id
        FROM (${cards}) AS settled
        JOIN squire_action_log AS log ON log.card_id = settled.card_id
        WHERE log.data_json <> '{}'
      `,
      clear: sql`data_json = '{}'`,
    },
    {
      // A post still waiting for its route is read once more.
      table: "squire_room_post",
      rows: sql`
        SELECT post.rowid AS row_id, named.atom AS thread_id
        FROM squire_room_post AS post, ${named("post.refs_json")}
        WHERE named.type = 'text' AND post.routing_json <> ${PENDING_ROUTING_JSON}
      `,
    },
    { table: "squire_card", rows: sql`SELECT row_id, thread_id FROM (${cards})` },
  ];
};
