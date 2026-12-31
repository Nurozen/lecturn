import { msg } from "gt-react";

import { m, type MessageResolver } from "../../i18n/messages";

/** Released apps show no approval code, only that the host did not answer. */
export const CONNECT_DEVICE_APPROVAL_UPDATE_NOTE = msg(
  "Update Lecturn on your other devices first. Older versions cannot show the approval code and only say that this computer did not answer.",
);

/** `accountEmail` names the account once several are known here, else null. */
export function connectDeviceApprovalDescription(
  accountEmail: string | null,
  resolve: MessageResolver = m,
): string {
  const rule =
    accountEmail === null
      ? resolve(
          msg(
            "Devices that sign in to your Lecturn Connect account wait until someone already connected here approves them.",
          ),
        )
      : resolve(
          msg(
            "Devices that sign in to {account} wait until someone already connected here approves them.",
            { account: accountEmail },
          ),
        );
  return `${rule} ${resolve(CONNECT_DEVICE_APPROVAL_UPDATE_NOTE)}`;
}
