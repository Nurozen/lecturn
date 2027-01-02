// @effect-diagnostics nodeBuiltinImport:off - FileSystem has no O_NOFOLLOW, positional writes or nanosecond times.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as HostProcess from "@lecturn/shared/HostProcess";
import * as Schema from "effect/Schema";

import { isSameFile, isServerInternalFileError } from "../auth/serverInternalPaths.ts";

const { O_CREAT, O_EXCL, O_RDONLY, O_RDWR, O_WRONLY } = NodeFS.constants;
// A symlink swapped in is not followed and a pipe does not hang the open. Windows lacks both flags.
const GUARDS = (NodeFS.constants.O_NOFOLLOW ?? 0) | (NodeFS.constants.O_NONBLOCK ?? 0);
const O_NOFOLLOW_ANY = 0x20000000;
/** For real paths. macOS also refuses a link in any folder, with a flag that excludes O_NOFOLLOW. */
export const REAL_PATH_GUARDS =
  HostProcess.Platform.defaultValue() === "darwin"
    ? O_NOFOLLOW_ANY | NodeFS.constants.O_NONBLOCK
    : GUARDS;

/** Fails when the open file is not one to read or write. */
type CheckFile = (handle: NodeFSP.FileHandle, filePath: string) => Promise<void>;

/** The file's key, a random id, the time of a write that failed for good, and whether it is settled. */
const COPY_NAME = /^([0-9a-f]{64})-[0-9a-f-]{36}(?:\.(\d+))?(\.done)?$/;
/** More than the longest path takes. */
const MAX_HEADER_BYTES = 64 * 1024;
const KEEP_COPY_MS = 30 * 24 * 60 * 60 * 1000;
// A save writes within milliseconds of its copy; only syncing the copy to a slow disk takes longer.
// Nobody reconnects to a killed server and edits the file again in this time. It counts both ways,
// since HFS+ and FAT round the time of the write down by up to two seconds.
const SAVE_TIME_MS = 2_000n;

const CopyHeader = Schema.fromJsonString(
  Schema.Struct({
    filePath: Schema.String,
    inode: Schema.String,
    oldBytes: Schema.Int,
    newBytes: Schema.Int,
  }),
);
const decodeCopyHeader = Schema.decodeUnknownSync(CopyHeader);
const encodeCopyHeader = Schema.encodeSync(CopyHeader);

const remove = (filePath: string) => NodeFSP.rm(filePath, { force: true }).catch(() => {});

async function withFile<A>(
  filePath: string,
  flags: number,
  use: (handle: NodeFSP.FileHandle, stat: NodeFS.BigIntStats) => Promise<A>,
): Promise<A> {
  const handle = await NodeFSP.open(filePath, flags);
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile()) throw new Error("This is not a regular file.");
    return await use(handle, stat);
  } finally {
    await handle.close();
  }
}

export const readSnapshot = (filePath: string, checkFile: CheckFile) =>
  withFile(filePath, O_RDONLY | REAL_PATH_GUARDS, async (handle, stat) => {
    await checkFile(handle, filePath);
    return { filePath, inode: String(stat.ino), bytes: await handle.readFile() };
  });
type FileSnapshot = Awaited<ReturnType<typeof readSnapshot>>;

/** Writes over the file without emptying it first, and returns when the text is on the disk. */
async function overwrite(handle: NodeFSP.FileHandle, bytes: Buffer) {
  let done = 0;
  while (done < bytes.length) {
    done += (await handle.write(bytes, done, bytes.length - done, done)).bytesWritten;
  }
  await handle.truncate(bytes.length);
  await handle.sync().catch((error: NodeJS.ErrnoException) => {
    // Some network and FUSE folders cannot sync.
    if (!["EINVAL", "ENOTSUP", "ENOSYS"].includes(error.code ?? "")) throw error;
  });
}

/** The start of the new text, and the old text from there on. */
function isHalfSaved(now: Buffer, old: Buffer, next: Buffer): boolean {
  let same = 0;
  while (same < now.length && now[same] === next[same]) same += 1;
  return now.subarray(same).equals(old.subarray(same));
}

/** What is there when the undo stopped part way too: at each place the old or the new byte. */
const isHalfUndone = (now: Buffer, old: Buffer, next: Buffer) =>
  now.length >= Math.min(old.length, next.length) &&
  now.every((byte, at) => byte === old[at] || byte === next[at]);

/** `readFile` goes on from where the handle stands. */
async function readFromStart(handle: NodeFSP.FileHandle): Promise<Buffer> {
  const chunks: Array<Buffer> = [];
  for await (const chunk of handle.createReadStream({ start: 0, autoClose: false })) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Asked right before a put-back, since another program can write while a large file is compared. */
const isUntouchedSince = async (handle: NodeFSP.FileHandle, { ctimeNs }: NodeFS.BigIntStats) =>
  (await handle.stat({ bigint: true })).ctimeNs === ctimeNs;

/** False when the file does not have the old text afterwards. Text that is not of this save stays. */
async function putBack(handle: NodeFSP.FileHandle, old: Buffer, next: Buffer): Promise<boolean> {
  const before = await handle.stat({ bigint: true });
  const now = await readFromStart(handle);
  if (now.equals(old)) return true;
  if (!now.equals(next) && !isHalfSaved(now, old, next)) return false;
  if (!(await isUntouchedSince(handle, before))) return false;
  await overwrite(handle, old);
  return true;
}

export const copyKey = (filePath: string) =>
  NodeCrypto.createHash("sha256").update(filePath).digest("hex");

export const listCopies = async (folder: string) =>
  (await NodeFSP.readdir(folder).catch((): Array<string> => [])).flatMap((name) => {
    if (name === ".gitignore") return [];
    const [, key, , done] = COPY_NAME.exec(name) ?? [];
    return { copyPath: NodePath.join(folder, name), key, settled: done !== undefined };
  });

/** Some file systems have no modes to change. Then the folder must be closed to others already. */
async function makePrivate(folder: string) {
  try {
    await NodeFSP.chmod(folder, 0o700);
  } catch (error) {
    for (const place of [folder, NodePath.dirname(folder)]) {
      if (((await NodeFSP.stat(place)).mode & 0o077) === 0) return;
    }
    throw error;
  }
}

async function writeCopy(folder: string, file: FileSnapshot, next: Buffer): Promise<string> {
  const { filePath, inode, bytes } = file;
  await NodeFSP.mkdir(folder, { recursive: true, mode: 0o700 });
  await makePrivate(folder);
  // Keeps the copies out of commits when a repository lies around this folder.
  await NodeFSP.writeFile(NodePath.join(folder, ".gitignore"), "*\n");
  const copyPath = NodePath.join(folder, `${copyKey(filePath)}-${NodeCrypto.randomUUID()}`);
  const sizes = { oldBytes: bytes.length, newBytes: next.length };
  const header = Buffer.from(`${encodeCopyHeader({ filePath, inode, ...sizes })}\n`);
  const handle = await NodeFSP.open(copyPath, "wx", 0o600);
  try {
    await overwrite(handle, Buffer.concat([header, bytes, next]));
  } catch (error) {
    await remove(copyPath);
    throw error;
  } finally {
    await handle.close();
  }
  return copyPath;
}

export type Replacement =
  | { readonly outcome: "replaced" }
  /** `current` is undefined when the file is gone. */
  | { readonly outcome: "changed"; readonly current: Buffer | undefined }
  | { readonly outcome: "not-copied"; readonly cause: unknown }
  | { readonly outcome: "failed"; readonly cause: unknown; readonly keptCopy?: string };

/**
 * Writes `next` into the file itself, since a renamed new file would lose its hard links, owner and
 * ACLs. A copy in `folder` holds the old text until that is done.
 */
export async function replaceFile(
  folder: string,
  file: FileSnapshot,
  next: Buffer,
  refuseChanged: boolean,
  checkFile: CheckFile,
): Promise<Replacement> {
  let copyPath: string;
  try {
    copyPath = await writeCopy(folder, file, next);
  } catch (cause) {
    return { outcome: "not-copied", cause };
  }
  let keep = false;
  try {
    // Opened only now, so a change made while the copy was written is seen.
    const flags = O_RDWR | REAL_PATH_GUARDS;
    return await withFile(file.filePath, flags, async (handle): Promise<Replacement> => {
      // The folders above can have changed while the copy was written.
      await checkFile(handle, file.filePath);
      const current = await handle.readFile();
      if (refuseChanged && !current.equals(file.bytes)) return { outcome: "changed", current };
      try {
        await overwrite(handle, next);
        return { outcome: "replaced" };
      } catch (cause) {
        const isPutBack = await putBack(handle, current, next).catch(() => undefined);
        if (isPutBack) return { outcome: "failed", cause };
        keep = true;
        let ending = ".done";
        if (isPutBack === undefined) {
          // The next start goes on with the undo, as long as nobody wrote after this time.
          const { ctimeNs } = await handle.stat({ bigint: true });
          const now = await readFromStart(handle);
          if (isHalfUndone(now, file.bytes, next)) ending = `.${ctimeNs}`;
        }
        await NodeFSP.rename(copyPath, copyPath + ending);
        copyPath += ending;
        return { outcome: "failed", cause, keptCopy: copyPath };
      }
    });
  } catch (cause) {
    if (keep) return { outcome: "failed", cause, keptCopy: copyPath };
    const isGone = refuseChanged && (cause as NodeJS.ErrnoException).code === "ENOENT";
    return isGone ? { outcome: "changed", current: undefined } : { outcome: "failed", cause };
  } finally {
    if (!keep) await remove(copyPath);
  }
}

/** Removes the file whose writing failed. False when that is in doubt and it stays. */
const removeMade = (made: NodeFSP.FileHandle, filePath: string) =>
  withFile(filePath, O_RDONLY | REAL_PATH_GUARDS, async (handle, stat) => {
    if (stat.ino === 0n || !isSameFile(stat, await made.stat({ bigint: true }))) return false;
    await NodeFSP.rm(filePath);
    return true;
  }).catch(() => false);

/** Undefined when it is done. `isLeft` tells that an unfinished file was not removed. */
export async function createFile(filePath: string, bytes: Buffer, checkFile: CheckFile) {
  const flags = O_WRONLY | O_CREAT | O_EXCL | REAL_PATH_GUARDS;
  let isLeft = false;
  return withFile(filePath, flags, async (handle) => {
    try {
      await checkFile(handle, filePath);
      await overwrite(handle, bytes);
    } catch (error) {
      // A refused file stays, as its path may lead to another one when it is removed. Opening and
      // closing a database would end the locks that this process has on it.
      isLeft =
        isServerInternalFileError(error) ||
        NodePath.basename(filePath).toLowerCase().includes(".sqlite") ||
        !(await removeMade(handle, filePath));
      throw error;
    }
  }).catch((cause: unknown) => ({ cause, isLeft }));
}

/** After a good save, what earlier ones left behind must never be put back. */
export async function forgetStoppedSaves(folder: string, filePath: string): Promise<void> {
  const key = copyKey(filePath);
  for (const copy of await listCopies(folder)) {
    if (copy.key === key && !copy.settled) await remove(copy.copyPath);
  }
}

/** Undefined when the server stopped while writing the copy, and so before it touched the file. */
export const readCopy = (copyPath: string) =>
  withFile(copyPath, O_RDONLY | GUARDS, async (handle, { size, mtimeMs }) => {
    const start = Buffer.alloc(MAX_HEADER_BYTES);
    await handle.read(start, 0, start.length, 0);
    const textStart = start.indexOf("\n") + 1;
    if (textStart === 0) return undefined;
    let header: typeof CopyHeader.Type;
    try {
      header = decodeCopyHeader(start.subarray(0, textStart).toString());
    } catch {
      // The decoder's own error would show the text.
      throw new Error("The copy has no valid header.");
    }
    const [, key, failedAt] = COPY_NAME.exec(NodePath.basename(copyPath)) ?? [];
    if (copyKey(header.filePath) !== key) throw new Error("The copy belongs to another file.");
    const nextStart = textStart + header.oldBytes;
    const end = nextStart + header.newBytes;
    if (size < end) return undefined;
    // Only as much is read as the stopped save had in memory itself.
    if (size > end) throw new Error("The copy is longer than its texts.");
    const content = await handle.readFile();
    const old = content.subarray(textStart, nextStart);
    const next = content.subarray(nextStart);
    return { ...header, copyPath, old, next, writtenAt: mtimeMs, failedAt };
  });
export type Copy = NonNullable<Awaited<ReturnType<typeof readCopy>>>;

/**
 * Puts the old text back, but only into a file that looks exactly as the stopped save left it.
 * Without `write` it answers "stopped" and changes nothing.
 */
export async function settleCopy(copy: Copy, write: boolean) {
  const { copyPath, filePath, old, next, failedAt } = copy;
  if ((await NodeFSP.realpath(filePath)) !== filePath) throw new Error("The file has moved.");
  const flags = (write ? O_RDWR : O_RDONLY) | REAL_PATH_GUARDS;
  return withFile(filePath, flags, async (handle, stat) => {
    const now = await handle.readFile();
    if (now.equals(old) || now.equals(next)) {
      await remove(copyPath);
      return "whole";
    }
    const sinceCopy = stat.ctimeMs - copy.writtenAt;
    const isAsLeft = failedAt
      ? String(stat.ctimeNs) === failedAt && isHalfUndone(now, old, next)
      : sinceCopy >= -SAVE_TIME_MS && sinceCopy <= SAVE_TIME_MS && isHalfSaved(now, old, next);
    const isStopped =
      isAsLeft && String(stat.ino) === copy.inode && (await isUntouchedSince(handle, stat));
    if (isStopped && !write) return "stopped";
    if (isStopped) await overwrite(handle, old);
    // The copy holds both texts, in case this was someone's work after all. No later start uses it.
    await NodeFSP.rename(copyPath, `${copyPath}.done`);
    return isStopped ? "put back" : "unknown";
  });
}

export async function removeExpiredCopies(folder: string, now: number): Promise<void> {
  for (const { copyPath, key } of await listCopies(folder)) {
    const stat = key && (await NodeFSP.lstat(copyPath).catch(() => undefined));
    if (stat && now - stat.mtimeMs > KEEP_COPY_MS) await remove(copyPath);
  }
}
