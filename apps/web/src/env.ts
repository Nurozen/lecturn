// Preload installs desktopBridge before web code runs, so module-load detection is reliable.
export const isElectron = typeof window !== "undefined" && window.desktopBridge !== undefined;

/** On by default; `LECTURN_HOSTED_AGENT_APPROVAL=0` turns hosted agent approval off for a web build. */
export const isHostedAgentApprovalEnabled = import.meta.env.LECTURN_HOSTED_AGENT_APPROVAL === "1";
