import { AuthFilesystemWriteScope, type EnvironmentId } from "@lecturn/contracts";
import { errorDisplayMessage } from "@lecturn/client-runtime/errors";
import { type AtomCommandResult, runAtomCommand } from "@lecturn/client-runtime/state/runtime";
import { msg } from "gt-react";
import { useEffect } from "react";

import { toastManager } from "~/components/ui/toast";
import { m } from "~/i18n/messages";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { projectEnvironment } from "~/state/projects";
import { environmentSession, readEnvironmentScope, sessionHasScope } from "~/state/session";

import { FileSaveCoordinator } from "./fileSaveCoordinator";
import {
  adoptUnansweredProjectFileWrite,
  clearProjectFileQueryData,
  confirmProjectFileQueryData,
  getProjectFileQueryAtom,
  getProjectFileWriteBase,
  getUnsavedProjectFileQueryData,
  hasProjectFileConflict,
  overwriteConflictedProjectFile,
  serverDiskError,
  settleProjectFileWrite,
} from "./projectFilesQueryState";

export interface FileSaveTarget {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly relativePath: string;
}

export type FilePendingListener = (relativePath: string, pending: boolean) => void;

export interface FileSaveSessionDeps {
  readonly debounceMs: number;
  readonly canPersist: (target: FileSaveTarget) => boolean;
  /** Calls `onWritable` each time the target environment regains write access. */
  readonly subscribeWritable: (target: FileSaveTarget, onWritable: () => void) => () => void;
  readonly persist: (
    target: FileSaveTarget,
    contents: string,
  ) => Promise<AtomCommandResult<unknown, unknown>>;
  readonly confirm: (target: FileSaveTarget, contents: string) => boolean;
  readonly readUnsaved: (target: FileSaveTarget) => string | null;
}

interface FileSaveSession {
  readonly coordinator: FileSaveCoordinator;
  /** Lease count per listener; surfaces may share one listener. */
  readonly listeners: Map<FilePendingListener, number>;
  readonly unsubscribeWritable: () => void;
  leases: number;
  /** The last release flushed, and the session stays open until that settles. */
  flushingOnRelease: boolean;
}

/**
 * One save session, so one ordered write queue, per file. A released session
 * stays open until its flush settles, so a surface rejoining meanwhile reuses
 * it instead of racing the flush. A session that cannot write closes at once,
 * and the next one, or regained write access, resumes the unsaved draft.
 */
export function createFileSaveSessions(deps: FileSaveSessionDeps) {
  const sessions = new Map<string, FileSaveSession>();

  const recover = (target: FileSaveTarget, coordinator: FileSaveCoordinator) => {
    if (!deps.canPersist(target)) return;
    const unsaved = deps.readUnsaved(target);
    if (unsaved !== null) coordinator.change(unsaved);
  };

  const create = (key: string, target: FileSaveTarget): FileSaveSession => {
    const listeners = new Map<FilePendingListener, number>();
    const coordinator: FileSaveCoordinator = new FileSaveCoordinator({
      debounceMs: deps.debounceMs,
      canPersist: () => deps.canPersist(target),
      // The last surface's listeners outlive it: a flush that settles after
      // the session is released still has to clear the pending marker.
      onPendingChange: (pending) => {
        for (const listener of listeners.keys()) listener(target.relativePath, pending);
      },
      persist: (contents) => deps.persist(target, contents),
      onConfirmed: (contents) => deps.confirm(target, contents),
      onSettled: () => {
        if (!session.flushingOnRelease) return;
        session.flushingOnRelease = false;
        if (session.leases === 0) {
          if (sessions.get(key) === session) sessions.delete(key);
          session.unsubscribeWritable();
        } else if (coordinator.unconfirmedContents !== null) {
          // A surface rejoined while the release flush failed; retry it once.
          recover(target, coordinator);
        }
      },
    });
    const unsubscribeWritable = deps.subscribeWritable(target, () => recover(target, coordinator));
    const session: FileSaveSession = {
      coordinator,
      listeners,
      unsubscribeWritable,
      leases: 0,
      flushingOnRelease: false,
    };
    return session;
  };

  const acquire = (target: FileSaveTarget, onPendingChange: FilePendingListener): (() => void) => {
    const key = fileSaveKey(target);
    const existing = sessions.get(key);
    const session = existing ?? create(key, target);
    sessions.set(key, session);
    session.leases += 1;
    session.listeners.set(onPendingChange, (session.listeners.get(onPendingChange) ?? 0) + 1);
    if (!existing) recover(target, session.coordinator);
    else if (session.coordinator.unconfirmedContents !== null) {
      onPendingChange(target.relativePath, true);
    }

    let released = false;
    return () => {
      if (released) return;
      released = true;
      session.leases -= 1;
      if (session.leases > 0) {
        const count = (session.listeners.get(onPendingChange) ?? 1) - 1;
        if (count > 0) session.listeners.set(onPendingChange, count);
        else session.listeners.delete(onPendingChange);
        return;
      }
      session.flushingOnRelease = true;
      session.coordinator.flush();
    };
  };

  return {
    /** Holds the file's session open until the returned release runs. */
    acquire,
    /** Edits for a file nobody holds open are dropped, so retired editors stay inert. */
    change(target: FileSaveTarget, contents: string): void {
      const session = sessions.get(fileSaveKey(target));
      if (session && session.leases > 0) session.coordinator.change(contents);
    },
    /** Saves the held-back draft, or forgets it. Works without a surface that holds the file open. */
    settle(
      target: FileSaveTarget,
      action: "save" | "discard",
      listener: FilePendingListener,
    ): void {
      const release = acquire(target, listener);
      const coordinator = sessions.get(fileSaveKey(target))?.coordinator;
      if (coordinator && action === "save") recover(target, coordinator);
      else coordinator?.discard();
      release();
    },
  };
}

function fileSaveKey({ environmentId, cwd, relativePath }: FileSaveTarget): string {
  return `${environmentId}\u0000${cwd}\u0000${relativePath}`;
}

const fileBanners = new Map<HTMLElement, string>();

/** Registers the place where a panel asks about the file, which stays there without a question. */
export function registerFileBanner(target: FileSaveTarget, element: HTMLElement): () => void {
  fileBanners.set(element, fileSaveKey(target));
  return () => void fileBanners.delete(element);
}

function isFileBannerOnScreen(target: FileSaveTarget): boolean {
  const key = fileSaveKey(target);
  // Safari before 17.4 has no checkVisibility. Two messages are better than none.
  return [...fileBanners].some(
    ([element, shown]) => shown === key && element.checkVisibility?.({ visibilityProperty: true }),
  );
}

const fileSaveSessions = createFileSaveSessions({
  debounceMs: 500,
  canPersist: ({ environmentId, cwd, relativePath }) =>
    readEnvironmentScope(environmentId, AuthFilesystemWriteScope) &&
    !hasProjectFileConflict(environmentId, cwd, relativePath),
  subscribeWritable: ({ environmentId }, onWritable) => {
    let writable = readEnvironmentScope(environmentId, AuthFilesystemWriteScope);
    return appAtomRegistry.subscribe(
      environmentSession.sessionStateAtom(environmentId),
      (state) => {
        const next = sessionHasScope(state, AuthFilesystemWriteScope);
        if (next && !writable) onWritable();
        writable = next;
      },
    );
  },
  persist: async ({ environmentId, cwd, relativePath }, contents) => {
    const { overwriting } = getProjectFileWriteBase(environmentId, cwd, relativePath);
    const write = () => {
      const { version } = getProjectFileWriteBase(environmentId, cwd, relativePath);
      return runAtomCommand(appAtomRegistry, projectEnvironment.writeFile, {
        environmentId,
        input: {
          cwd,
          relativePath,
          contents,
          ...(version === undefined ? {} : { expectedVersion: version }),
        },
      });
    };
    let result = await write();
    if (await adoptUnansweredProjectFileWrite(environmentId, cwd, relativePath, result)) {
      result = await write();
    }
    settleProjectFileWrite(environmentId, cwd, relativePath, contents, result);
    // An error that left this function would end all later saves of the file.
    try {
      const diskError = serverDiskError(result);
      if (diskError) {
        toastManager.add({
          // Each pause in typing tries again, and that must not stack up notices.
          id: "server-disk-unwritable",
          type: "error",
          title: m(msg("Could not save file")),
          description: errorDisplayMessage(diskError, m),
        });
        return result;
      }
      const conflict = hasProjectFileConflict(environmentId, cwd, relativePath);
      if (conflict && isFileBannerOnScreen({ environmentId, cwd, relativePath })) return result;
      if (overwriting && result._tag === "Failure") {
        toastManager.add({
          type: "error",
          title: m(msg("Could not save file")),
          description: relativePath,
        });
      } else if (conflict) {
        toastManager.add({
          type: "warning",
          title: m(
            msg(
              "{path} changed on disk, so your last changes to it are not saved. Open the file to choose what to keep.",
              { path: relativePath },
            ),
          ),
        });
      }
    } catch (error) {
      console.error(error);
    }
    return result;
  },
  confirm: ({ environmentId, cwd, relativePath }, contents) =>
    confirmProjectFileQueryData(environmentId, cwd, relativePath, contents),
  readUnsaved: ({ environmentId, cwd, relativePath }) =>
    getUnsavedProjectFileQueryData(environmentId, cwd, relativePath)?.contents ?? null,
});

/** Holds the file's save session while the surface is mounted; the last surface to leave flushes. */
export function useFileSaveSession(
  { environmentId, cwd, relativePath }: FileSaveTarget,
  onPendingChange: FilePendingListener,
): void {
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- the lease is a mount-scoped external resource; React runs every unmount cleanup before mount setups, so a surface switch flushes before the next surface recovers.
  useEffect(
    () => fileSaveSessions.acquire({ environmentId, cwd, relativePath }, onPendingChange),
    [environmentId, cwd, relativePath, onPendingChange],
  );
}

export function changeFileSaveSession(target: FileSaveTarget, contents: string): void {
  fileSaveSessions.change(target, contents);
}

/** Writes the draft over the file that changed on disk. */
export function overwriteChangedFile(target: FileSaveTarget, listener: FilePendingListener): void {
  overwriteConflictedProjectFile(target.environmentId, target.cwd, target.relativePath);
  fileSaveSessions.settle(target, "save", listener);
}

/** Drops the draft and shows the file that changed on disk. */
export function loadChangedFile(target: FileSaveTarget, listener: FilePendingListener): void {
  const { environmentId, cwd, relativePath } = target;
  clearProjectFileQueryData(environmentId, cwd, relativePath);
  fileSaveSessions.settle(target, "discard", listener);
  appAtomRegistry.refresh(getProjectFileQueryAtom(environmentId, cwd, relativePath));
}
