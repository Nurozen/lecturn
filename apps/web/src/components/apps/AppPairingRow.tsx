import { msg, T, useMessages } from "gt-react";
import { APP_PAIRING_APPROVE_LABEL } from "@lecturn/client-runtime/state/app-status";

import { Button } from "../ui/button";
import type { AppsSidebarPairing } from "./AppsSidebar.logic";
import { useConnectedAppCommands } from "./useConnectedAppCommands";

const PAIRING_DESCRIPTIONS: Readonly<Record<AppsSidebarPairing["kind"], string>> = {
  new: msg("Wants to connect"),
  changed: msg("Asks to run a different command"),
  renew: msg("Asks for a new credential"),
  repair: msg("Asks to pair again"),
};

const PAIRING_DESCRIPTIONS_ON_MACHINE: Readonly<
  Record<AppsSidebarPairing["kind"], (machine: string) => string>
> = {
  new: (machine) => msg("Wants to connect on {machine}", { machine }),
  changed: (machine) => msg("Asks to run a different command on {machine}", { machine }),
  renew: (machine) => msg("Asks for a new credential on {machine}", { machine }),
  repair: (machine) => msg("Asks to pair again on {machine}", { machine }),
};

/** A waiting pairing request, answerable in place; Settings > Connected apps has the details. */
export function AppPairingRow({ pairing }: { readonly pairing: AppsSidebarPairing }) {
  const resolveMessage = useMessages();
  const commands = useConnectedAppCommands(pairing.environmentId);
  const disabled = !commands.canManage || commands.busyAppId === pairing.app.appId;
  const description = pairing.machineLabel
    ? PAIRING_DESCRIPTIONS_ON_MACHINE[pairing.kind](pairing.machineLabel)
    : PAIRING_DESCRIPTIONS[pairing.kind];
  return (
    <li
      data-thread-selection-safe
      data-testid="app-pairing-row"
      className="lecturn-hierarchy-branch flex list-none flex-col gap-1.5 pt-2 pb-1"
    >
      <span className="flex min-h-7 items-center text-xs text-sidebar-foreground/80">
        {resolveMessage(description)}
      </span>
      <span className="flex items-center gap-1.5">
        <Button
          size="xs"
          variant="outline"
          disabled={disabled}
          onClick={() => void commands.deny(pairing.app)}
        >
          <T>Deny</T>
        </Button>
        <Button size="xs" disabled={disabled} onClick={() => void commands.approve(pairing.app)}>
          {resolveMessage(APP_PAIRING_APPROVE_LABEL[pairing.kind])}
        </Button>
      </span>
    </li>
  );
}
