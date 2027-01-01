// @effect-diagnostics nodeBuiltinImport:off - FileSystem has no O_NOFOLLOW, positional writes or nanosecond times.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import * as Schema from "effect/Schema";

const { O_CREAT, O_EXCL, O_RDONLY, O_RDWR, O_WRONLY } = NodeFS.constants;
// A symlink swapped in is not followed and a pipe does not hang the open. Windows lacks both flags.
const GUARDS = (NodeFS.constants.O_NOFOLLOW ?? 0) | (NodeFS.constants.O_NONBLOCK ?? 0);

/** The file's key, a random id, the time of a write that failed for good, and whether it is settled. */
const COPY_NAME = /^([0-9a-f]{64})-[0-9a-f-]{36}(?:\.(\d+))?(\.done)?$/;
const MAX_COPY_BYTES = 64 * 1024 * 1024;
const KEEP_COPY_MS = 30 * 24 * 60 * 60 * 1000;
// A save writes within milliseconds of its copy; only syncing the copy to a slow disk takes longer.
// Nobody reconnects to a killed server and edits the file again in this time.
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
  access: number,
  use: (handle: NodeFSP.FileHandle, stat: NodeFS.BigIntStats) => Promise<A>,
): Promise<A> {
  const handle = await NodeFSP.open(filePath, access | GUARDS);
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile()) throw new Error("This is not a regular file.");
    return await use(handle, stat);
  } finally {
    await handle.close();
  }
}

export const readSnapshot = (filePath: string) =>
  withFile(filePath, O_RDONLY, async (handle, stat) => ({
    filePath,
    inode: String(stat.ino),
    bytes: await handle.readFile(),
  }));
type FileSnapshot = Awaited<ReturnType<typeof readSnapshot>>;

/** Writes over the file without emptying it first, and returns when the text is on the disk. */
async function overwrite(handle: NodeFSP.FileHandle, bytes: Buffer, oldLength: number) {
  let done = 0;
  while (done < bytes.length) {
    done += (await handle.write(bytes, done, bytes.length - done, done)).bytesWritten;
  }
  if (bytes.length < oldLength) await handle.truncate(bytes.length);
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

/** Asked right before a put-back, since another program can write while a large file is compared. */
const isUntouchedSince = async (handle: NodeFSP.FileHandle, { ctimeNs }: NodeFS.BigIntStats) =>
  (await handle.stat({ bigint: true })).ctimeNs === ctimeNs;

/** False when the file does not have the old text afterwards. Text that is not of this save stays. */
async function putBack(handle: NodeFSP.FileHandle, old: Buffer, next: Buffer): Promise<boolean> {
  const before = await handle.stat({ bigint: true });
  const chunks: Array<Buffer> = [];
  for await (const chunk of handle.createReadStream({ start: 0, autoClose: false })) {
    chunks.push(chunk);
  }
  const now = Buffer.concat(chunks);
  if (now.equals(old)) return true;
  if (!now.equals(next) && !isHalfSaved(now, old, next)) return false;
  if (!(await isUntouchedSince(handle, before))) return false;
  await overwrite(handle, old, now.length);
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

async function writeCopy(folder: string, file: FileSnapshot, next: Buffer): Promise<string> {
  const { filePath, inode, bytes } = file;
  await NodeFSP.mkdir(folder, { recursive: true });
  await NodeFSP.chmod(folder, 0o700);
  // Keeps the copies out of searches when a workspace lies around this folder.
  await NodeFSP.writeFile(NodePath.join(folder, ".gitignore"), "*\n");
  const copyPath = NodePath.join(folder, `${copyKey(filePath)}-${NodeCrypto.randomUUID()}`);
  const sizes = { oldBytes: bytes.length, newBytes: next.length };
  const header = Buffer.from(`${encodeCopyHeader({ filePath, inode, ...sizes })}\n`);
  const handle = await NodeFSP.open(copyPath, "wx", 0o600);
  try {
    await overwrite(handle, Buffer.concat([header, bytes, next]), 0);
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
    return await withFile(file.filePath, O_RDWR, async (handle): Promise<Replacement> => {
      const current = await handle.readFile();
      if (refuseChanged && !current.equals(file.bytes)) return { outcome: "changed", current };
      try {
        await overwrite(handle, next, current.length);
        return { outcome: "replaced" };
      } catch (cause) {
        if (await putBack(handle, current, next).catch(() => false)) {
          return { outcome: "failed", cause };
        }
        keep = true;
        // With the exact time of the failed write, any later one can be told apart from it.
        const { ctimeNs } = await handle.stat({ bigint: true });
        await NodeFSP.rename(copyPath, `${copyPath}.${ctimeNs}`);
        copyPath += `.${ctimeNs}`;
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

/** Fails with EEXIST when there is a file. A file that it cannot finish is removed again. */
export const createFile = (filePath: string, bytes: Buffer) =>
  withFile(filePath, O_WRONLY | O_CREAT | O_EXCL, async (handle, { dev, ino }) => {
    try {
      await overwrite(handle, bytes, 0);
    } catch (error) {
      const there = await NodeFSP.lstat(filePath, { bigint: true }).catch(() => undefined);
      if (there?.ino === ino && there.dev === dev) await remove(filePath);
      throw error;
    }
  });

/** After a good save, what earlier ones left behind must never be put back. */
export async function forgetStoppedSaves(folder: string, filePath: string): Promise<void> {
  const key = copyKey(filePath);
  for (const copy of await listCopies(folder)) {
    if (copy.key === key && !copy.settled) await remove(copy.copyPath);
  }
}

/** Undefined when the server stopped while writing the copy, and so before it touched the file. */
export const readCopy = (copyPath: string) =>
  withFile(copyPath, O_RDONLY, async (handle, { size, mtimeMs }) => {
    if (size > MAX_COPY_BYTES) throw new Error("The copy is too large.");
    const content = await handle.readFile();
    const textStart = content.indexOf("\n") + 1;
    if (textStart === 0) return undefined;
    let header: typeof CopyHeader.Type;
    try {
      header = decodeCopyHeader(content.subarray(0, textStart).toString());
    } catch {
      // The decoder's own error would show the text.
      throw new Error("The copy has no valid header.");
    }
    const [, key, failedAt] = COPY_NAME.exec(NodePath.basename(copyPath)) ?? [];
    if (copyKey(header.filePath) !== key) throw new Error("The copy belongs to another file.");
    const text = content.subarray(textStart);
    const nextEnd = header.oldBytes + header.newBytes;
    if (text.length < nextEnd) return undefined;
    const old = text.subarray(0, header.oldBytes);
    const next = text.subarray(header.oldBytes, nextEnd);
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
  return withFile(filePath, write ? O_RDWR : O_RDONLY, async (handle, stat) => {
    const now = await handle.readFile();
    if (now.equals(old) || now.equals(next)) {
      await remove(copyPath);
      return "whole";
    }
    const sinceCopy = stat.ctimeMs - copy.writtenAt;
    const isItsTime = failedAt
      ? String(stat.ctimeNs) === failedAt
      : sinceCopy >= 0n && sinceCopy <= SAVE_TIME_MS;
    const isStopped =
      isItsTime &&
      String(stat.ino) === copy.inode &&
      isHalfSaved(now, old, next) &&
      (await isUntouchedSince(handle, stat));
    if (isStopped && !write) return "stopped";
    if (isStopped) await overwrite(handle, old, now.length);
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
