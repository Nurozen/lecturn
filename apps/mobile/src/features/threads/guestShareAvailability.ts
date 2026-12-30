import { managedCapabilityDenial, type ServerConfig } from "@lecturn/contracts";

export function canShareWithGuest(
  permitted: boolean,
  config:
    | {
        readonly settings: Pick<ServerConfig["settings"], "guestSharingEnabled">;
        readonly managedPolicy?: ServerConfig["managedPolicy"];
      }
    | undefined,
) {
  return (
    permitted &&
    config?.settings.guestSharingEnabled === true &&
    managedCapabilityDenial(config.managedPolicy, "connect") === undefined
  );
}

/**
 * Lecturn: a Squire thread is Squire's to run and a Lecturn App thread belongs to its app, so
 * neither offers "Share with guest". The server refuses both as well.
 */
export function isGuestShareableThread(
  thread: { readonly squire?: unknown } | null | undefined,
  project: { readonly appBinding?: unknown } | null | undefined,
): boolean {
  return thread != null && thread.squire == null && project?.appBinding == null;
}
