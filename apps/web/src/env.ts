// Preload installs desktopBridge before web code runs, so module-load detection is reliable.
export const isElectron = typeof window !== "undefined" && window.desktopBridge !== undefined;

export const isSecretsFeatureEnabled = ["1", "true"].includes(
  import.meta.env.LECTURN_FEATURE_SECRETS?.trim().toLowerCase() ?? "",
);

/** Hosted agent approval ships off; `LECTURN_HOSTED_AGENT_APPROVAL` turns it on for a web build. */
export const isHostedAgentApprovalEnabled = import.meta.env.LECTURN_HOSTED_AGENT_APPROVAL === "1";
