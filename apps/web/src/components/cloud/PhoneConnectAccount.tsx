import { msg, T, useGT, useMessages } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import { Link } from "@tanstack/react-router";
import { RadioTowerIcon } from "lucide-react";
import { useId } from "react";
import { phoneConnectAccount, type PhoneConnectSnapshot } from "../../cloud/phoneConnectAccount";
import { usePhoneConnectAccount } from "../../cloud/useConnectAccountAuth";
import { hasPhoneConnectAccount } from "../../lib/androidHostAccess";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "../ui/sidebar";

function phoneConnectLabel(
  { status, error }: PhoneConnectSnapshot,
  resolve: MessageResolver,
): string {
  if (!status)
    return error ? resolve(msg("Status unavailable")) : resolve(msg("Checking account…"));
  if (!status.configured) return resolve(msg("App update needed"));
  if (status.state === "loading") return resolve(msg("Checking account…"));
  if (status.state === "signed-in") return status.account?.email ?? resolve(msg("Signed in"));
  if (status.state === "authorizing") return resolve(msg("Signing in…"));
  if (status.state === "error") return resolve(msg("Sign-in needs attention"));
  return resolve(msg("Signed out"));
}

export function PhoneConnectSidebarEntry({
  labelClassName,
}: { readonly labelClassName?: string | undefined } = {}) {
  const resolveMessage = useMessages();
  const snapshot = usePhoneConnectAccount();
  const { setOpenMobile } = useSidebar();
  if (!hasPhoneConnectAccount()) return null;
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton
          className="h-auto min-h-11"
          render={<Link to="/settings/connections" onClick={() => setOpenMobile(false)} />}
        >
          <RadioTowerIcon />
          <span className={cn("min-w-0", labelClassName)}>
            <span className="block">Lecturn Connect</span>
            <span className="block truncate text-xs text-muted-foreground">
              {phoneConnectLabel(snapshot, resolveMessage)}
            </span>
          </span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

export function PhoneConnectAccountSection() {
  const snapshot = usePhoneConnectAccount();
  if (!hasPhoneConnectAccount()) return null;
  return <PhoneConnectAccountContent snapshot={snapshot} />;
}

function PhoneConnectAccountContent({ snapshot }: { readonly snapshot: PhoneConnectSnapshot }) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const { status, busy, error } = snapshot;
  const id = useId();
  const authorizing = status?.state === "authorizing";
  const loading = status?.state === "loading";
  const hasAccount = status?.account != null;
  const needsReset = status?.state === "error" && !hasAccount;
  return (
    <section
      aria-labelledby={id}
      style={{ maxHeight: "max(10rem, calc(var(--workspace-viewport-height, 100dvh) - 5rem))" }}
      className="min-w-0 overflow-y-auto overscroll-contain space-y-3 rounded-xl border border-primary/20 bg-primary/5 p-4"
    >
      <h2 id={id} className="flex items-center gap-2 font-semibold">
        <RadioTowerIcon className="size-4" />
        Lecturn Connect
      </h2>
      <p role="status" className="break-words text-sm">
        {phoneConnectLabel(snapshot, resolveMessage)}
      </p>
      {status && !status.configured ? (
        <p className="text-sm text-muted-foreground">
          <T>Update Lecturn on this phone to a build configured for native Connect sign-in.</T>
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">
          <T>
            Sign in to discover your environments. Signing in does not publish this phone or change
            your plan.
          </T>
        </p>
      )}
      {error || status?.state === "error" ? (
        <p role="alert" className="text-sm text-destructive">
          {error ??
            (hasAccount
              ? gt("Connect session needs attention. Sign out and sign in again.")
              : gt("Sign-in could not be completed. Reset sign-in and try again."))}
        </p>
      ) : null}
      {authorizing ? (
        <p className="text-sm text-muted-foreground">
          <T>Finish signing in in the native sign-in screen. Close that screen to cancel.</T>
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {!hasAccount && !needsReset && !authorizing ? (
          <Button
            disabled={busy || loading || !status?.configured}
            onClick={() => void phoneConnectAccount.begin()}
          >
            <T>Sign in to Lecturn Connect</T>
          </Button>
        ) : null}
        {hasAccount || needsReset ? (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void phoneConnectAccount.logout()}
          >
            {hasAccount ? gt("Sign out") : gt("Reset sign-in")}
          </Button>
        ) : null}
        <Button variant="ghost" disabled={busy} onClick={() => void phoneConnectAccount.refresh()}>
          <T>Refresh status</T>
        </Button>
      </div>
      {busy ? (
        <p role="status" className="text-xs text-muted-foreground">
          <T>Updating account…</T>
        </p>
      ) : null}
    </section>
  );
}
