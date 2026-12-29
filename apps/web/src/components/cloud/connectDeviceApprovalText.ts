/** Released apps show no approval code, only that the host did not answer. */
export const CONNECT_DEVICE_APPROVAL_UPDATE_NOTE =
  "Update Lecturn on your other devices first. Older versions cannot show the approval code and only say that this computer did not answer.";

/** `accountEmail` names the account once several are known here, else null. */
export function connectDeviceApprovalDescription(accountEmail: string | null): string {
  return `Devices that sign in to ${accountEmail ?? "your Lecturn Connect account"} wait until someone already connected here approves them. ${CONNECT_DEVICE_APPROVAL_UPDATE_NOTE}`;
}
