import type { StaveStatus } from "@lecturn/contracts";
import { T, useGT, useMessages } from "gt-react";
import { staveOperationLabel, staveProviderSupportText } from "./staveCompatibility.logic";

export function StaveCompatibilityNotice({ status }: { status: StaveStatus | null | undefined }) {
  const gt = useGT();
  const m = useMessages();
  const unavailable = status?.features?.unsupportedOperations ?? [];
  const diagnostics = status?.diagnostics ?? [];
  if (unavailable.length === 0 && diagnostics.length === 0) return null;
  return (
    <div className="space-y-2 text-xs text-muted-foreground" role="status">
      {unavailable.length > 0 ? (
        <p>
          {gt(
            "Unavailable with this binary: {operations}. Select a compatible binary to enable these actions.",
            {
              operations: unavailable.map((kind) => staveOperationLabel(kind, m)).join(", "),
            },
          )}
        </p>
      ) : null}
      {diagnostics.map((diagnostic) => (
        <p key={`${diagnostic.code}:${diagnostic.message}`}>{diagnostic.message}</p>
      ))}
    </div>
  );
}

const PROVIDER_LABELS: Record<string, string> = {
  codex: "Codex",
  claude: "Claude Code",
  cursor: "Cursor",
  grok: "Grok",
  githubCopilot: "GitHub Copilot",
  opencode: "OpenCode",
};
export function StaveMemoryProviderSupport({
  providers,
}: {
  providers: StaveStatus["memoryWiringProviders"];
}) {
  const m = useMessages();
  if (providers === undefined)
    return (
      <p className="text-xs text-muted-foreground">
        <T>This server has not reported provider memory support.</T>
      </p>
    );
  return (
    <div className="space-y-2 text-xs">
      <p className="text-muted-foreground">
        <T>
          Adapter support for attached Stave memory. This does not confirm a live memory connection.
        </T>
      </p>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
        {providers.map((row) => (
          <div key={row.provider} className="contents">
            <dt>{PROVIDER_LABELS[row.provider] ?? row.provider}</dt>
            <dd className="text-muted-foreground">{staveProviderSupportText(row, m)}</dd>
          </div>
        ))}
      </dl>
      {providers.some((row) => row.limitation === "external_server_unsupported") ? (
        <p className="text-muted-foreground">
          <T>External OpenCode servers do not receive this machine's memory configuration.</T>
        </p>
      ) : null}
    </div>
  );
}
