import { mFallback } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import {
  isStaveAdmissionError,
  isStaveRpcError,
  staveAdmissionErrorMessage,
  staveAdmissionErrorTag,
  staveRpcErrorMessage,
} from "./stave.ts";

describe("staveAdmissionErrorMessage", () => {
  it("maps each typed admission tag to a readable message", () => {
    expect(staveAdmissionErrorMessage({ _tag: "StaveWorktreeForbiddenError" }, mFallback)).toMatch(
      /space root/,
    );
    expect(staveAdmissionErrorMessage({ _tag: "StaveArchivedProjectError" }, mFallback)).toMatch(
      /archived/,
    );
    expect(staveAdmissionErrorMessage({ _tag: "StaveSpaceTransitioningError" }, mFallback)).toMatch(
      /archived or destroyed/,
    );
  });

  it("maps the wire codes the HTTP path emits", () => {
    expect(staveAdmissionErrorTag({ code: "stave_worktree_forbidden" })).toBe(
      "StaveWorktreeForbiddenError",
    );
    expect(staveAdmissionErrorTag({ code: "archived_project" })).toBe("StaveArchivedProjectError");
    expect(staveAdmissionErrorTag({ code: "space_transitioning" })).toBe(
      "StaveSpaceTransitioningError",
    );
  });

  it("finds the typed error nested under an envelope or cause", () => {
    expect(staveAdmissionErrorTag({ error: { _tag: "StaveArchivedProjectError" } })).toBe(
      "StaveArchivedProjectError",
    );
    const wrapped = new Error("request failed", {
      cause: { _tag: "StaveSpaceTransitioningError" },
    });
    expect(staveAdmissionErrorTag(wrapped)).toBe("StaveSpaceTransitioningError");
  });

  it("returns null for unrelated failures so callers keep their own wording", () => {
    expect(
      staveAdmissionErrorMessage({ _tag: "WorktreeError", message: "boom" }, mFallback),
    ).toBeNull();
    expect(staveAdmissionErrorMessage(new Error("boom"), mFallback)).toBeNull();
    expect(staveAdmissionErrorMessage(null, mFallback)).toBeNull();
    expect(staveAdmissionErrorMessage("stave_worktree_forbidden", mFallback)).toBeNull();
    expect(isStaveAdmissionError(undefined)).toBe(false);
  });

  it("does not loop on self-referential causes", () => {
    const error: { _tag: string; cause?: unknown } = { _tag: "Other" };
    error.cause = error;
    expect(staveAdmissionErrorTag(error)).toBeNull();
  });
});

describe("staveRpcErrorMessage", () => {
  it("maps each StaveUnavailableError reason", () => {
    expect(
      staveRpcErrorMessage(
        { _tag: "StaveUnavailableError", reason: "disabled_by_server" },
        mFallback,
      ),
    ).toBe("Stave is turned off on this server (LECTURN_STAVE=false).");
    expect(
      staveRpcErrorMessage(
        { _tag: "StaveUnavailableError", reason: "disabled_in_settings" },
        mFallback,
      ),
    ).toMatch(/disabled in settings/);
    expect(
      staveRpcErrorMessage({ _tag: "StaveUnavailableError", reason: "binary_missing" }, mFallback),
    ).toMatch(/No runnable Stave binary/);
  });

  it("falls back to the server message for an unknown unavailable reason", () => {
    expect(
      staveRpcErrorMessage(
        { _tag: "StaveUnavailableError", reason: "later", message: "soon" },
        mFallback,
      ),
    ).toBe("soon");
  });

  it("describes a project that is not a space", () => {
    expect(
      staveRpcErrorMessage({ _tag: "StaveNotSpaceError", workspaceRoot: "/x" }, mFallback),
    ).toBe("This project is not a Stave space (no .stave.yaml at its root).");
  });

  it("quotes the verb, code and message of a failed command", () => {
    expect(
      staveRpcErrorMessage(
        {
          _tag: "StaveCommandError",
          verb: "status",
          code: "git_failed",
          message: "fatal: not a git repository",
        },
        mFallback,
      ),
    ).toBe("`stave status` failed (git_failed): fatal: not a git repository");
  });

  it("finds the typed error nested under an envelope or cause", () => {
    expect(
      staveRpcErrorMessage(
        { error: { _tag: "StaveNotSpaceError", workspaceRoot: "/x" } },
        mFallback,
      ),
    ).toMatch(/not a Stave space/);
    const wrapped = new Error("request failed", {
      cause: { _tag: "StaveUnavailableError", reason: "binary_missing" },
    });
    expect(staveRpcErrorMessage(wrapped, mFallback)).toMatch(/No runnable Stave binary/);
    expect(isStaveRpcError(wrapped)).toBe(true);
  });

  it("returns null for admission refusals and unrelated failures", () => {
    expect(staveRpcErrorMessage({ _tag: "StaveArchivedProjectError" }, mFallback)).toBeNull();
    expect(staveRpcErrorMessage(new Error("boom"), mFallback)).toBeNull();
    expect(staveRpcErrorMessage(null, mFallback)).toBeNull();
    expect(isStaveRpcError(undefined)).toBe(false);
  });

  it("does not loop on self-referential causes", () => {
    const error: { _tag: string; cause?: unknown } = { _tag: "Other" };
    error.cause = error;
    expect(isStaveRpcError(error)).toBe(false);
  });
});
