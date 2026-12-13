import { linkPreparedEnvironmentForDecisions } from "./manualDecisionLink";
import {
  createAtomCommandScheduler,
  createRuntimeCommand,
} from "@lecturn/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";
import {
  linkEnvironmentToCloud,
  type CloudLinkMode,
  type CloudLinkTarget,
  unlinkEnvironmentFromCloud,
  unpublishPrimaryEnvironmentBeforeSignOut,
  updateCloudPreferences,
} from "./linkEnvironment";

const cloudLinkScheduler = createAtomCommandScheduler();
const cloudLinkConcurrency = {
  mode: "serial" as const,
  key: (input: { readonly target: CloudLinkTarget }) => input.target.environmentId,
};

export const linkEnvironment = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:cloud:link-environment",
  scheduler: cloudLinkScheduler,
  concurrency: cloudLinkConcurrency,
  execute: (input: {
    readonly target: CloudLinkTarget;
    readonly clerkToken: string;
    readonly mode?: CloudLinkMode;
    readonly organizationId?: string;
    readonly publishAgentActivity?: boolean;
  }) => linkEnvironmentToCloud(input),
});

export const unlinkEnvironment = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:cloud:unlink-environment",
  scheduler: cloudLinkScheduler,
  concurrency: cloudLinkConcurrency,
  execute: (input: { readonly target: CloudLinkTarget; readonly clerkToken: string | null }) =>
    unlinkEnvironmentFromCloud(input),
});

export const updateEnvironmentPreferences = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:cloud:update-environment-preferences",
  scheduler: cloudLinkScheduler,
  concurrency: cloudLinkConcurrency,
  execute: (input: {
    readonly target: CloudLinkTarget;
    readonly publishAgentActivity: boolean;
    readonly holdWebhooksWhileOffline?: boolean;
  }) => updateCloudPreferences(input),
});

export const unpublishBeforeSignOut = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:cloud:unpublish-before-sign-out",
  scheduler: cloudLinkScheduler,
  concurrency: cloudLinkConcurrency,
  execute: (input: {
    readonly target: CloudLinkTarget;
    readonly clerkToken: string | null;
    readonly userId: string;
  }) => unpublishPrimaryEnvironmentBeforeSignOut(input),
});

export const linkRemoteDecisionEnvironment = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:cloud:link-remote-decisions",
  scheduler: cloudLinkScheduler,
  concurrency: {
    mode: "serial",
    key: (input: Parameters<typeof linkPreparedEnvironmentForDecisions>[0]) => input.environmentId,
  },
  execute: linkPreparedEnvironmentForDecisions,
});
