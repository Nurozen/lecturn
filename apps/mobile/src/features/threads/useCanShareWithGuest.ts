import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@lecturn/client-runtime/state/shell";

import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { canShareWithGuest, isGuestShareableThread } from "./guestShareAvailability";

/**
 * Whether this thread offers "Share with guest": it is an ordinary thread, the user may create links there, and its
 * Guest links beta is on (Settings > Labs). The server refuses links while the beta is off.
 * Guests arrive through Lecturn Connect, so a policy that turns Connect off hides sharing too.
 */
export function useCanShareWithGuest(
  thread: Pick<EnvironmentThreadShell, "environmentId" | "squire"> | null,
  project: Pick<EnvironmentProject, "appBinding"> | null,
): boolean {
  const environmentId = thread?.environmentId ?? null;
  const permitted = useAtomValue(serverEnvironment.createGuestShare.permissionAtom(environmentId));
  const available = useAtomValue(environmentServerConfigsAtom, (configs) =>
    canShareWithGuest(permitted, environmentId === null ? undefined : configs.get(environmentId)),
  );
  return available && isGuestShareableThread(thread, project);
}
