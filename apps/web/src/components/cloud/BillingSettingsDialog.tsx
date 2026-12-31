import { T, useGT } from "gt-react";
import { CreditCardIcon, Link2Icon } from "lucide-react";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import { readBillingCheckoutAccount, resolveBillingAccountHint } from "../../cloud/accountPicker";
import { knownConnectAccountsAtom } from "../../cloud/knownAccounts";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { isHostedStaticApp } from "../../hostedPairing";
import { useConnectAccountPicker } from "../clerk/ConnectAccountPicker";
import { Dialog, DialogPopup, DialogTitle, DialogDescription } from "../ui/dialog";
import { SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import { TeamsAccount } from "./TeamsAccount";
import { BillingAccount } from "./BillingAccount";

/** Holds the one account both tabs act as. It lives as long as the dialog is open. */
function AccountSettingsTab({ tab }: { readonly tab: "billing" | "teams" }) {
  const known = useAtomValue(knownConnectAccountsAtom);
  const [hosted] = useState(isHostedStaticApp);
  const [checkoutAccountId] = useState(() => (hosted ? readBillingCheckoutAccount() : null));
  const account = useConnectAccountPicker("account-settings", {
    preferredAccountId: hosted
      ? resolveBillingAccountHint({
          search: window.location.search,
          checkoutAccountId,
          knownAccountIds: known.accountIds,
        })
      : null,
  });
  return tab === "billing" ? (
    <BillingAccount embedded account={account} />
  ) : (
    <TeamsAccount account={account} />
  );
}

export function BillingSettingsDialog({
  open,
  onOpenChange,
  onConnections,
  initialTab = "billing",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConnections?: () => void;
  initialTab?: "billing" | "teams";
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const [tab, setTab] = useState<"billing" | "teams">(initialTab);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup
        surface="settings-glass"
        className="h-[min(760px,85dvh)] max-w-4xl overflow-hidden"
        bottomStickOnMobile={false}
      >
        <DialogTitle className="sr-only">
          <T>Account settings</T>
        </DialogTitle>
        <DialogDescription className="sr-only">
          <T>Manage your Lecturn Connect subscription and payment settings.</T>
        </DialogDescription>
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <aside className="lecturn-celestial-sidebar shrink-0 border-b bg-sidebar/70 p-4 sm:w-52 sm:border-e sm:border-b-0 sm:p-5">
            <p className="mb-4 pe-8 text-lg font-semibold">
              <T>Account settings</T>
            </p>
            <nav aria-label={gt("Account settings")} className="flex gap-2 sm:flex-col">
              <button
                type="button"
                onClick={() => setTab("billing")}
                aria-current={tab === "billing" ? "page" : undefined}
                className="flex items-center gap-2 rounded-lg border border-primary/25 bg-primary/10 px-3 py-2 text-sm font-medium"
              >
                <CreditCardIcon className="size-4" />
                <T>Billing</T>
              </button>
              <button
                type="button"
                aria-current={tab === "teams" ? "page" : undefined}
                onClick={() => setTab("teams")}
                className="rounded-lg px-3 py-2 text-left text-sm hover:bg-muted"
              >
                <T>Teams</T>
              </button>
              <button
                type="button"
                data-lecturn-hover
                className="flex items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                onClick={() => {
                  if (onConnections) onConnections();
                  else {
                    onOpenChange(false);
                    void navigate({ to: "/settings/connections" });
                  }
                }}
              >
                <Link2Icon className="size-4" />
                <T>Connections</T>
              </button>
            </nav>
            <p className="mt-8 hidden text-xs leading-relaxed text-muted-foreground sm:block">
              <T>Your workspace stays yours. Connect brings it with you.</T>
            </p>
          </aside>
          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain sm:pt-3">
            <AccountSettingsTab tab={tab} />
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}

export function BillingSettingsMenuItem({ labelClassName }: { readonly labelClassName?: string }) {
  const [open, setOpen] = useState(false);
  if (!hasCloudPublicConfig()) return null;
  return (
    <>
      <SidebarMenuItem>
        <SidebarMenuButton onClick={() => setOpen(true)}>
          <CreditCardIcon />
          <span className={labelClassName}>
            <T>Billing</T>
          </span>
        </SidebarMenuButton>
      </SidebarMenuItem>
      <BillingSettingsDialog open={open} onOpenChange={setOpen} />
    </>
  );
}
