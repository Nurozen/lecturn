import type { Plugin } from "vite-plus";

const MARKER_FILE = ".well-known/lecturn-agent-approval.json";

/** Hosted agent approval is on unless the flag holds a value other than `1` or `true`. */
export function hostedAgentApprovalEnabled(value: string | undefined): boolean {
  return ["", "1", "true"].includes(value?.trim().toLowerCase() ?? "");
}

/**
 * Publishes the marker file that tells environments this app can approve agent sign-ins. Without
 * the file they offer only the sign-in code, so it must never sit in `public/`.
 */
export function hostedAgentApprovalPlugin(enabled: boolean): Plugin {
  return {
    name: "lecturn:hosted-agent-approval",
    apply: "build",
    generateBundle() {
      if (!enabled) return;
      this.emitFile({
        type: "asset",
        fileName: MARKER_FILE,
        source: '{"approvalPath":"/approve-agent"}',
      });
    },
  };
}
