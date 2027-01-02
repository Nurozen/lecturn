// @effect-diagnostics nodeBuiltinImport:off - Only a native SQLite handle can probe the ownership lock.
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

export const ownershipLockPath = (stateDir: string) =>
  NodePath.join(stateDir, "server-owner.sqlite");

export const isSqliteBusy = (cause: unknown) =>
  cause instanceof Error &&
  (("errcode" in cause && cause.errcode === 5) ||
    ("code" in cause && cause.code === "SQLITE_BUSY"));

/**
 * Whether a running server holds a state folder's ownership lock; "unknown" when the lock file
 * is missing or cannot be read. Read-only, so it never creates the lock file.
 */
export const readServerOwnership = (stateDir: string): "held" | "free" | "unknown" => {
  let db: NodeSqlite.DatabaseSync | undefined;
  try {
    db = new NodeSqlite.DatabaseSync(ownershipLockPath(stateDir), { readOnly: true, timeout: 0 });
    db.prepare("SELECT 1 FROM sqlite_schema").get();
    return "free";
  } catch (cause) {
    return isSqliteBusy(cause) ? "held" : "unknown";
  } finally {
    db?.close();
  }
};
