import type { EnvironmentId } from "@lecturn/contracts";
import { useServerConfigs } from "~/state/entities";

/** An older server drops the quoted response, and the agent would get only its marker. */
export function useSupportsResponseReply(environmentId: EnvironmentId): boolean {
  const configs = useServerConfigs();
  return configs.get(environmentId)?.environment.capabilities.responseContext === true;
}
