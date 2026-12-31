import type { ContextualDraft } from "./contextualDraft";
import {
  CommandId,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  MessageId,
  ThreadId,
  type ChatAttachment,
  type ModelSelection,
  type OrchestrationMessageContext,
  type ProjectId,
  type ProviderInteractionMode,
  type RuntimeMode,
} from "@lecturn/contracts";
import {
  deriveThreadTitleSeed,
  threadTitleTextFromPrompt,
} from "@lecturn/client-runtime/operations";
import { splitsSurrogatePair } from "@lecturn/shared/assistantCitations";
import { msg } from "gt-react-native";

import { m } from "../i18n/messages";
import type { UploadedMobileAttachment } from "./attachmentUpload";

export interface ProjectThreadStartTurnSpec {
  readonly contextual?: ContextualDraft;
  readonly projectId: ProjectId;
  readonly projectCwd: string;
  readonly threadId: string;
  readonly commandId: string;
  readonly messageId: string;
  readonly createdAt: string;
  readonly text: string;
  readonly titleText?: string;
  readonly context?: OrchestrationMessageContext;
  readonly uploadedAttachments: ReadonlyArray<UploadedMobileAttachment | ChatAttachment>;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly workspaceMode: "local" | "worktree";
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly startFromOrigin: boolean;
  /** Tracked repositories a new worktree takes, by path; absent leaves the choice to the server. */
  readonly worktreeRepositories?: ReadonlyArray<string>;
  readonly worktreeBranchName: string;
}

export function buildProjectThreadStartTurnInput(spec: ProjectThreadStartTurnSpec) {
  const title = deriveThreadTitleSeed(
    { text: spec.titleText ?? spec.text, attachments: spec.uploadedAttachments },
    m,
  );
  const isWorktree = spec.workspaceMode === "worktree";
  return {
    commandId: CommandId.make(spec.commandId),
    creationSource: "mobile" as const,
    threadId: ThreadId.make(spec.threadId),
    message: {
      messageId: MessageId.make(spec.messageId),
      role: "user" as const,
      text: spec.text,
      ...(spec.context ? { context: spec.context } : {}),
      attachments: spec.uploadedAttachments,
    },
    modelSelection: spec.modelSelection,
    titleSeed: title,
    runtimeMode: spec.runtimeMode,
    interactionMode: spec.interactionMode,
    bootstrap: {
      createThread: {
        ...(spec.contextual ? { contextual: spec.contextual } : {}),
        projectId: spec.projectId,
        title,
        modelSelection: spec.modelSelection,
        runtimeMode: spec.runtimeMode,
        interactionMode: spec.interactionMode,
        branch: spec.branch,
        worktreePath: isWorktree ? null : spec.worktreePath,
        createdAt: spec.createdAt,
      },
      ...(isWorktree
        ? {
            prepareWorktree: {
              projectCwd: spec.projectCwd,
              // The launch needs a base ref; the server ignores it for a plain project folder.
              baseBranch: spec.branch ?? "HEAD",
              branch: spec.worktreeBranchName,
              ...(spec.startFromOrigin ? { startFromOrigin: true } : {}),
              ...(spec.worktreeRepositories === undefined
                ? {}
                : { repositories: spec.worktreeRepositories.map((path) => ({ path })) }),
            },
            runSetupScript: true,
          }
        : {}),
    },
    createdAt: spec.createdAt,
  };
}

/** Relaunches a thread's first message in the project checkout, after its worktree setup is cancelled. */
export function buildWorkLocallyStartTurnInput(input: {
  readonly metadata: Pick<
    ProjectThreadStartTurnSpec,
    "commandId" | "messageId" | "threadId" | "createdAt"
  >;
  readonly thread: Pick<
    ProjectThreadStartTurnSpec,
    "projectId" | "modelSelection" | "runtimeMode"
  > & { readonly title: string };
  readonly projectCwd: string;
  readonly message: {
    readonly text: string;
    readonly context?: OrchestrationMessageContext | undefined;
    readonly attachments: ReadonlyArray<ChatAttachment>;
  };
}) {
  const { metadata, thread, message } = input;
  return buildProjectThreadStartTurnInput({
    ...metadata,
    projectId: thread.projectId,
    projectCwd: input.projectCwd,
    text: message.text,
    titleText: thread.title,
    ...(message.context ? { context: message.context } : {}),
    uploadedAttachments: message.attachments,
    modelSelection: thread.modelSelection,
    runtimeMode: thread.runtimeMode,
    // A new thread never inherits an older thread's plan mode; the app has no way to leave it.
    interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
    workspaceMode: "local",
    branch: null,
    worktreePath: null,
    startFromOrigin: false,
    worktreeBranchName: "",
  });
}

export function deriveThreadTitleFromPrompt(value: string): string {
  const title = threadTitleTextFromPrompt(value, m) || m(msg("New thread"));
  if (title.length <= 72) return title;
  const end = splitsSurrogatePair(title, 69) ? 68 : 69;
  return `${title.slice(0, end).trimEnd()}...`;
}
