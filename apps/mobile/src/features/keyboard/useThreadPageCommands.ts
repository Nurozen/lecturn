import type { EnvironmentThreadShell } from "@lecturn/client-runtime/state/shell";
import {
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  type EnvironmentId,
} from "@lecturn/contracts";

import { useEnvironmentServerConfig } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { resolveThreadRouteControls } from "../threads/threadRouteControls";
import { offeredThreadPageCommands, type ThreadPageCommand } from "./threadPageCommands";

/** The pages the palette and the hardware keys may open over the thread on screen. */
export function useThreadPageCommands(
  environmentId: EnvironmentId | null,
  thread: Pick<EnvironmentThreadShell, "squire"> | null,
): ReadonlyArray<ThreadPageCommand> {
  const squireSupported =
    useEnvironmentServerConfig(environmentId)?.environment.capabilities.squire === true;
  const canReadTerminal = useEnvironmentScope(environmentId, AuthTerminalReadScope);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  return offeredThreadPageCommands({
    controls: resolveThreadRouteControls({ squire: thread?.squire, squireSupported }),
    canOpenTerminal: canReadTerminal || canOperateTerminal,
  });
}
