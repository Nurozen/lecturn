import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import {
  AuthAccessReadScope,
  type AuthAccessStreamEvent,
  type EnvironmentId,
  type ServerSettings,
} from "@lecturn/contracts";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import type { useUpdateEnvironmentSettings } from "../hooks/useSettings";
import { authEnvironment } from "../state/auth";
import { useEnvironmentQuery } from "../state/query";
import { useEnvironmentScope } from "../state/session";

/**
 * Only a host that can hold devices for approval sends their list. Its settings cannot tell: an
 * older host drops the setting, and this client fills in "off" for it.
 */
export function hostHoldsConnectDevices(access: AuthAccessStreamEvent | null): boolean {
  return access?.type === "snapshot" && access.payload.connectDevices !== undefined;
}

/** False until the host has answered, and when this session cannot read its access list. */
export function useHostHoldsConnectDevices(environmentId: EnvironmentId | null): boolean {
  const canReadAccess = useEnvironmentScope(environmentId, AuthAccessReadScope);
  const access = useEnvironmentQuery(
    environmentId !== null && canReadAccess
      ? authEnvironment.accessChanges({ environmentId, input: null })
      : null,
  );
  return hostHoldsConnectDevices(access.data);
}

/** Older hosts accept the write and keep nothing, so only the settings they send back count. */
function connectDeviceApprovalSaved(saved: ServerSettings | undefined): boolean {
  return saved?.requireConnectDeviceApproval === true;
}

/** Turns approval on; resolves false, with the reason on screen, when it is not on afterwards. */
export function turnOnConnectDeviceApproval(
  updateSettings: ReturnType<typeof useUpdateEnvironmentSettings>,
): Promise<boolean> {
  return new Promise((resolve) =>
    updateSettings(
      { requireConnectDeviceApproval: true },
      {
        onSaved: (saved) => {
          const on = connectDeviceApprovalSaved(saved);
          if (!on) {
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: m(msg("Approval for new devices is still off")),
                description: m(msg("Update Lecturn on that computer, then try again.")),
              }),
            );
          }
          resolve(on);
        },
        onFailed: () => resolve(false),
      },
    ),
  );
}
