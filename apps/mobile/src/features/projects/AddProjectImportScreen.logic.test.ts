import {
  AppId,
  type ExternalSessionSummary,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@lecturn/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  bulkImportFailureDetails,
  folderProviderCountsLabel,
  importFolders,
} from "./AddProjectImportScreen.logic";

describe("folderProviderCountsLabel", () => {
  it("names each instance with its count and falls back to the driver kind", () => {
    const claude = ProviderInstanceId.make("claude-work");
    const codex = ProviderInstanceId.make("codex");
    expect(
      folderProviderCountsLabel(
        [
          {
            providerInstanceId: claude,
            driverKind: ProviderDriverKind.make("claudeAgent"),
            count: 4,
          },
          { providerInstanceId: codex, driverKind: ProviderDriverKind.make("codex"), count: 2 },
        ],
        new Map([[claude, "Claude Code"]]),
      ),
    ).toBe("Claude Code (4) · codex (2)");
  });
});

describe("importFolders", () => {
  it("never answers a folder with the hidden project on it", () => {
    const session = (cwd: string) =>
      ({
        cwd,
        sessionId: cwd,
        providerInstanceId: ProviderInstanceId.make("codex"),
        driverKind: ProviderDriverKind.make("codex"),
        updatedAt: "2026-01-01T00:00:00.000Z",
      }) as unknown as ExternalSessionSummary;
    const plain = { id: "plain", workspaceRoot: "/work/shared" };
    const app = (id: string, workspaceRoot: string) => ({
      id,
      workspaceRoot,
      appBinding: { appId: AppId.make("com.example.rocket"), workspaceRoot },
    });
    const folders = importFolders(
      [session("/work/shared"), session("/work/app")],
      [plain, app("app-shared", "/work/shared"), app("app-only", "/work/app")],
    );
    expect(Object.fromEntries(folders.map((folder) => [folder.cwd, folder.project]))).toEqual({
      "/work/shared": plain,
      "/work/app": null,
    });
  });
});

describe("bulkImportFailureDetails", () => {
  it("leads with the summary and lists each failed session", () => {
    expect(
      bulkImportFailureDetails("2 sessions could not be imported.", [
        { title: "Fix login", message: "That session no longer exists." },
        { title: "Refactor", message: "That session could not be read." },
      ]),
    ).toBe(
      "2 sessions could not be imported.\n\nFix login: That session no longer exists.\n\nRefactor: That session could not be read.",
    );
  });
});
