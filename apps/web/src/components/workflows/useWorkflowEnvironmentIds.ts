import { type EnvironmentId, WORKFLOWS_AVAILABLE } from "@lecturn/contracts";

import { useServerConfigs } from "../../state/entities";
import { useConnectedEnvironmentIds } from "../../state/environments";

/**
 * The connected environments whose server has workflows turned on in Labs. None while this build
 * has no workflows, even if an older server still reports them on.
 */
export function useWorkflowEnvironmentIds(): ReadonlyArray<EnvironmentId> {
  const connectedIds = useConnectedEnvironmentIds();
  const configs = useServerConfigs();
  if (!WORKFLOWS_AVAILABLE) return [];
  return connectedIds.filter((id) => configs.get(id)?.settings.workflowsEnabled === true);
}
