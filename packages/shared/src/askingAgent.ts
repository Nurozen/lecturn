interface AskingAgent {
  readonly agentName?: string;
}

function askingAgentLine({ agentName }: AskingAgent): string {
  return agentName === undefined
    ? "Asked by a background agent"
    : `Asked by background agent "${agentName}"`;
}

/** Puts who asks in front of the reason of an approval that a background agent asks for. */
export function withAskingAgent(reason: string | undefined, agent: AskingAgent): string {
  const line = askingAgentLine(agent);
  return reason === undefined ? line : `${line}. ${reason}`;
}

/** Undoes `withAskingAgent`; the same words anywhere else belong to the reason itself. */
export function withoutAskingAgent(reason: string, agent: AskingAgent): string | undefined {
  const line = askingAgentLine(agent);
  if (reason === line) return undefined;
  return reason.startsWith(`${line}. `) ? reason.slice(line.length + 2) : reason;
}
