import {
  MOBILE_DEFAULT_THEME_ID,
  MOBILE_THEME_IDS,
  type MobileThemeId,
} from "@lecturn/shared/themePalettes";

import { SHOWCASE_SCENES, type ShowcaseScene } from "./mobile-showcase-environment.ts";

export { SHOWCASE_SCENES };
export type { ShowcaseScene };

// Capture-only (batch-112b85): scenes added for the components/ui split and the native cluster.
const CAPTURE_B112_SCENES: ReadonlyArray<ShowcaseScene> = ["lang-de", "lang-ja", "issues", "issues-menu", "issues-views", "issues-leave", "pulls-views", "issue", "pr-diff", "pr-large", "pr-large-open", "source-control-github", "issue-tracker", "approval", "squire-home", "squire-slash", "composer-slash", "status-rows", "git-overview-end", "git-commit", "git-commit-kb", "git-commit-end", "git-branches-list", "git-branches-kb", "git-branches-end", "thread-prs", "thread-prs-end", "thread-prs-link", "queue-sheet", "queue-sheet-end", "agents-sheet", "agents-sheet-end", "work-sheet", "comment-kb", "pr-edit", "pr-edit-kb", "pr-inline-kb", "pr-review-kb", "pr-reviewers-kb", "pr-labels-kb", "pr-filter-kb", "pr-files-end", "thread-settings-end", "thread-settings-kb", "add-environment-kb", "code-tall", "code-tall-mid", "quote-press", "quote-after", "ref-links", "steer-fold", "steer-open", "mcp-card", "secret-card", "secret-typed", "secret-shown", "question-tall", "question-tall-end", "terminal-font", "filter-project", "filter-new", "filter-clear", "review-refresh", "pr-back", "back-pulls", "back-usage", "link-settings", "cold-start", "device-approval", "apps-search", "apps-open", "apps-back", "catalog", "catalog-forms", "catalog-feedback", "catalog-dialog", "catalog-prompt", "catalog-sheet", "pr-review", "scheduled-thread", "code-file-select", "image-open", "feed", "feed-up", "feed-expand", "feed-collapse", "composer-model", "composer-at", "terminal-menu", "terminal-select", "home-search", "home-search-late", "feed-time", "thread-snooze", "thread-autosettle", "snooze-custom", "nav-flip", "thread-kb", "thread-kb-closed", "composer-chips", "message-chips", "dpop-upgrade", "dpop-relaunch", "svg-marker", "voice-env", "voice-method", "snooze-duration", "split-button", "split-menu", "pdf-file", "pdf-zoom", "pdf-open", "files-sheet", "files-scroll", "tool-commands", "tool-command-open", "usage-large", "rail-sidebar", "add-project-stave", "stave-space", "stave-saga", "lang-page", "lang-es-page", "lang-es-settings", "lang-es-fork", "lang-en", "settings-source-control", "compact-notice", "compact-kept", "question-preview", "question-preview-end", "terminal-long", "terminal-long-up", "search-empty", "no-env", "home-accounts", "accounts-working", "lang-en-wait", "shelf-snoozed", "thread-swipe", "swipe-large", "pr-review-end", "code-jump", "command-palette", "command-palette-end", "command-palette-type", "arrange", "arrange-drag", "pr-filter", "pr-labels"];

export type ShowcaseAppearance = "light" | "dark";

export const SHOWCASE_THEMES = MOBILE_THEME_IDS;
const DEFAULT_SHOWCASE_THEME = MOBILE_DEFAULT_THEME_ID;
export type ShowcaseTheme = MobileThemeId;

export interface ShowcaseStoreAssetSpec {
  readonly store: "apple" | "google-play";
  readonly directory: string;
  readonly width: number;
  readonly height: number;
  readonly minimumUploadCount: number;
  readonly maximumUploadCount: number;
  readonly maximumFileSizeBytes?: number;
}

export interface ShowcaseIosDevice {
  readonly id: string;
  readonly platform: "ios";
  readonly simulator: string;
  readonly simulatorDeviceType?: string;
  readonly appearance: ShowcaseAppearance;
  readonly theme: ShowcaseTheme;
  readonly orientation?: "portrait" | "landscape";
  readonly fold?: "closed" | "open";
  readonly scenes: ReadonlyArray<ShowcaseScene>;
  readonly storeAsset: ShowcaseStoreAssetSpec;
}

export interface ShowcaseAndroidDevice {
  readonly id: string;
  readonly platform: "android";
  readonly avd: string;
  readonly appearance: ShowcaseAppearance;
  readonly theme: ShowcaseTheme;
  readonly abi?: "arm64-v8a" | "x86_64" | "x86" | "armeabi-v7a";
  readonly scenes: ReadonlyArray<ShowcaseScene>;
  readonly viewport?: {
    readonly width: number;
    readonly height: number;
    readonly density?: number;
  };
  readonly storeAsset: ShowcaseStoreAssetSpec;
}

export type ShowcaseDevice = ShowcaseIosDevice | ShowcaseAndroidDevice;

export interface ShowcaseConfig {
  readonly outputDirectory: string;
  readonly metroPort: number;
  readonly settleDelayMs: number;
  readonly devices: ReadonlyArray<ShowcaseDevice>;
}

const ANDROID_ABIS = ["arm64-v8a", "x86_64", "x86", "armeabi-v7a"] as const;

function resolveShowcaseAndroidAbi(
  value: string | undefined,
): NonNullable<ShowcaseAndroidDevice["abi"]> {
  if (!value) return "arm64-v8a";
  if (ANDROID_ABIS.some((abi) => abi === value)) {
    return value as NonNullable<ShowcaseAndroidDevice["abi"]>;
  }
  throw new Error(
    `Unsupported LECTURN_SHOWCASE_ANDROID_ABI '${value}'. Use ${ANDROID_ABIS.join(", ")}.`,
  );
}

const config: ShowcaseConfig = {
  outputDirectory: "artifacts/app-store/screenshots",
  // A dedicated port prevents captures from attaching to another dev server's bundle.
  metroPort: 8199,
  settleDelayMs: 2_500,
  devices: [
    {
      id: "iphone-6.9",
      platform: "ios",
      simulator: "Lecturn Showcase iPhone 17 Pro Max",
      simulatorDeviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro-Max",
      appearance: "dark",
      theme: DEFAULT_SHOWCASE_THEME,
      scenes: ["thread", "terminal", "review", "threads", "apps", "environments", "pulls", "settings", "usage", "pull-request", "usage-tab", "composer-long", "thread-open", "composer-open", "agent-activity", "settings-appearance", "settings-notifications", "settings-threads", "settings-providers", "settings-about", "settings-navigation", "settings-projects", "settings-search", "settings-select", "settings-back", "git-sheet", "draft-long", "settings-end", "settings-threads-end", "settings-general", "settings-labs", "settings-microphone", "settings-environments", "connections", "zip", "settings-labs-on", "connections-end", "new-task", "draft", "undo", "environment-detail", "pr-actions", "thread-menu", "app-threads", "settings-voice", "thread-actions", "thread-git", "thread-settings", "pr-files", "add-environment", "review-files", "pr-reviewers", "code-thread", "code-file", "code-file-py", "contextual", "decisions", "review-comment", "md-thread", "md-media", "md-image", "review-switch", "home-pill", "home-pill-closed", "pulls-pill", "pulls-pill-closed", "settings-scheduled-new", "plan-thread", "add-project", ...CAPTURE_B112_SCENES, "settings-voice-models"],
      storeAsset: {
        store: "apple",
        directory: "apple/iphone-6.9",
        width: 1320,
        height: 2868,
        minimumUploadCount: 1,
        maximumUploadCount: 200,
      },
    },
    {
      id: "iphone-6.5",
      platform: "ios",
      simulator: "Lecturn Showcase iPhone 14 Plus",
      simulatorDeviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-14-Plus",
      appearance: "dark",
      theme: DEFAULT_SHOWCASE_THEME,
      scenes: ["thread", "terminal", "review", "threads", "apps", "environments", "pulls", "settings", "usage", "pull-request", "usage-tab", "composer-long", "thread-open", "composer-open", "settings-appearance", "settings-notifications", "settings-threads", "settings-providers", "settings-about", "settings-navigation", "settings-projects", "settings-search", "settings-select", "settings-back", "git-sheet", "draft-long", "settings-end", "settings-threads-end", "settings-general", "settings-labs", "settings-microphone", "settings-environments", "connections", "zip", "settings-labs-on", "connections-end"],
      storeAsset: {
        store: "apple",
        directory: "apple/iphone-6.5",
        width: 1284,
        height: 2778,
        minimumUploadCount: 1,
        maximumUploadCount: 20,
      },
    },
    ...(["closed", "open"] as const).map((fold): ShowcaseIosDevice => ({
      id: `iphone-duo-${fold}`,
      platform: "ios",
      simulator: `Lecturn Showcase iPhone Duo ${fold}`,
      simulatorDeviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-Duo",
      appearance: "dark",
      theme: DEFAULT_SHOWCASE_THEME,
      orientation: fold === "closed" ? "portrait" : "landscape",
      fold,
      // Both poses share one ten-image App Store slot.
      scenes: ["thread", "terminal", "review", "threads", "environments"],
      storeAsset: {
        store: "apple",
        directory: `apple/iphone-duo-${fold}`,
        width: fold === "closed" ? 1398 : 2853,
        height: fold === "closed" ? 2034 : 2007,
        minimumUploadCount: 1,
        maximumUploadCount: 5,
      },
    })),
    {
      id: "ipad-13",
      platform: "ios",
      simulator: "iPad Pro 13-inch (M5)",
      simulatorDeviceType: "com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13-inch-M5-16GB",
      appearance: "dark",
      theme: DEFAULT_SHOWCASE_THEME,
      orientation: "landscape",
      // Lock screens ignore app rotation; headless landscape captures would be sideways.
      // Capture-only (batch-93ac95): iPad gets the draft, git sheet, fork page, Voice and thread bar menu scenes.
      scenes: ["thread", "terminal", "review", "threads", "environments", "settings", "draft", "git-sheet", "app-threads", "settings-voice", "thread-actions", "thread-git", "thread-settings", "pr-files", "add-environment", "review-files", "pr-reviewers", "code-thread", "code-file", "code-file-py", "contextual", "decisions", "review-comment", "composer-long", "settings-appearance", "usage", "settings-threads", "settings-labs", "pr-actions", "apps", "pulls", "usage-tab", "pull-request", "draft-long", "composer-mic", "md-thread", "md-media", "md-image", "review-switch", "home-pill", "home-pill-closed", "pulls-pill", "pulls-pill-closed", "settings-scheduled-new", "plan-thread", "settings-search", "thread-menu", "zip", "connections", "add-project", "settings-source-control", ...CAPTURE_B112_SCENES, "settings-voice-models"],
      storeAsset: {
        store: "apple",
        directory: "apple/ipad-13",
        width: 2752,
        height: 2064,
        minimumUploadCount: 1,
        // Capture-only (batch-93ac95): evidence runs exceed the store cap of 10.
        maximumUploadCount: 200,
      },
    },
    {
      id: "pixel",
      platform: "android",
      avd: "Pixel_10_Pro",
      // Apple Silicon defaults to ARM64; Blacksmith Linux CI overrides to x86_64 for KVM.
      abi: resolveShowcaseAndroidAbi(process.env.LECTURN_SHOWCASE_ANDROID_ABI),
      appearance: "dark",
      theme: DEFAULT_SHOWCASE_THEME,
      viewport: {
        width: 1080,
        height: 1920,
        density: 420,
      },
      scenes: [
        "thread",
        "terminal",
        "review",
        "threads",
        "environments",
        "agent-activity",
        "settings",
        "apps",
        "pulls",
        "usage",
        "scheduled-tasks",
        "scheduled-task-new",
        "environment-detail",
        "maintenance",
        "pull-request",
        "usage-tab",
        "new-task",
        "draft",
        "add-project",
        "add-import",
        "add-stave",
        "app-threads",
        "undo",
        "drafts-swipe",
        "add-account",
        "settings-back",
        "settings-select",
        "search-back",
        "thread-open",
        "thread-back",
        "decisions",
        "decisions-back",
        "pr-watch-back",
        "settings-search",
        "composer-long",
        "settings-appearance",
        "settings-notifications",
        "settings-threads",
        "settings-providers",
        "settings-about",
        "settings-navigation",
        "settings-projects",
        "git-sheet",
        "draft-long",
        "settings-end",
        "settings-threads-end",
        "settings-general",
        "settings-labs",
        "settings-microphone",
        "settings-environments",
        "connections",
        "zip",
        "settings-labs-on",
        "connections-end",
        "pr-actions",
        "thread-menu",
        "composer-mic",
        // Capture-only (batch-93ac95): bar-refactor scenes (AppBar menus, sheets, fork pages).
        "home-filter",
        "thread-git",
        "thread-terminal",
        "thread-actions",
        "review-comment",
        "git-branches",
        "git-confirm",
        "browser",
        "settings-voice",
        "settings-voice-models",
        "settings-legal",
        "add-folders",
        "add-sessions",
        "squire",
        "squire-room",
        "thread-settings",
        "pr-files",
        "add-environment",
        "review-files",
        "pr-reviewers",
        "contextual",
        "decisions",
        "code-thread",
        "code-file",
        "code-file-py",
        // Capture-only (batch-89fa7d): native Markdown, review section switch, filter pills, scheduled task.
        "md-thread", "md-media", "md-image", "review-switch", "home-pill", "home-pill-closed", "pulls-pill", "pulls-pill-closed", "settings-scheduled-new", "plan-thread", ...CAPTURE_B112_SCENES,
      ],
      storeAsset: {
        store: "google-play",
        directory: "google-play/phone",
        width: 1080,
        height: 1920,
        minimumUploadCount: 2,
        maximumUploadCount: 200,
        maximumFileSizeBytes: 8 * 1024 * 1024,
      },
    },
    {
      id: "android-tablet-7",
      platform: "android",
      avd: "Pixel_10_Pro",
      abi: resolveShowcaseAndroidAbi(process.env.LECTURN_SHOWCASE_ANDROID_ABI),
      appearance: "dark",
      theme: DEFAULT_SHOWCASE_THEME,
      viewport: {
        width: 1080,
        height: 1920,
        density: 264,
      },
      scenes: ["thread", "terminal", "review", "threads", "environments", "agent-activity", "settings", "settings-voice", "usage-tab", "apps", "pulls", "pull-request", "settings-appearance", "git-sheet", "thread-actions", "draft", "composer-long", ...CAPTURE_B112_SCENES, "settings-voice-models"],
      storeAsset: {
        store: "google-play",
        directory: "google-play/tablet-7",
        width: 1080,
        height: 1920,
        minimumUploadCount: 4,
        maximumUploadCount: 200,
        maximumFileSizeBytes: 8 * 1024 * 1024,
      },
    },
    {
      id: "android-tablet-10",
      platform: "android",
      avd: "Pixel_10_Pro",
      abi: resolveShowcaseAndroidAbi(process.env.LECTURN_SHOWCASE_ANDROID_ABI),
      appearance: "dark",
      theme: DEFAULT_SHOWCASE_THEME,
      viewport: {
        width: 1440,
        height: 2560,
        density: 288,
      },
      scenes: [
        "thread",
        "terminal",
        "review",
        "threads",
        "environments",
        "agent-activity",
        "settings",
        "apps",
        "pulls",
        "usage",
        "scheduled-tasks",
        "scheduled-task-new",
        "environment-detail",
        "maintenance",
        "pull-request",
        "usage-tab",
        "new-task",
        "draft",
        "add-project",
        "add-import",
        "add-stave",
        "app-threads",
        "undo",
        "drafts-swipe",
        "add-account",
        "settings-back",
        "settings-select",
        "search-back",
        "thread-open",
        "thread-back",
        "decisions",
        "decisions-back",
        "pr-watch-back",
        "settings-search",
        "composer-long",
        "settings-appearance",
        "settings-notifications",
        "settings-threads",
        "settings-providers",
        "settings-about",
        "settings-navigation",
        "settings-projects",
        "git-sheet",
        "draft-long",
        "settings-end",
        "settings-threads-end",
        "settings-general",
        "settings-labs",
        "settings-microphone",
        "settings-environments",
        "connections",
        "zip",
        "settings-labs-on",
        "connections-end",
        "pr-actions",
        "thread-menu",
        "composer-mic",
        // Capture-only (batch-93ac95): bar-refactor scenes (AppBar menus, sheets, fork pages).
        "home-filter",
        "thread-git",
        "thread-terminal",
        "thread-actions",
        "review-comment",
        "git-branches",
        "git-confirm",
        "browser",
        "settings-voice",
        "settings-voice-models",
        "settings-legal",
        "add-folders",
        "add-sessions",
        "squire",
        "squire-room",
        "thread-settings",
        "pr-files",
        "add-environment",
        "review-files",
        "pr-reviewers",
        "contextual",
        "code-thread",
        "code-file",
        "code-file-py",
        // Capture-only (batch-89fa7d): native Markdown, review section switch, filter pills, scheduled task.
        "md-thread", "md-media", "md-image", "review-switch", "home-pill", "home-pill-closed", "pulls-pill", "pulls-pill-closed", "settings-scheduled-new", "plan-thread", ...CAPTURE_B112_SCENES,
      ],
      storeAsset: {
        store: "google-play",
        directory: "google-play/tablet-10",
        width: 1440,
        height: 2560,
        minimumUploadCount: 4,
        maximumUploadCount: 200,
        maximumFileSizeBytes: 8 * 1024 * 1024,
      },
    },
  ],
};

export default config;
