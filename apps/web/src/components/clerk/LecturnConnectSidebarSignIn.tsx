import { hasPhoneConnectAccount } from "../../lib/androidHostAccess";
import { PhoneConnectSidebarEntry } from "../cloud/PhoneConnectAccount";
import { useAuth } from "@clerk/react";
import { T } from "gt-react";
import { LogInIcon, RotateCwIcon } from "lucide-react";

import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import { retryClerkLoad, useClerkLoadFailed } from "./clerkLoadFailure";
import { ConnectAccountMenu } from "./ConnectAccountMenu";
import { useLecturnConnectAuthPrompt } from "./useLecturnConnectAuthPrompt";

/** `labelClassName` lets the phone icon rail keep the label for screen readers only. */
export function LecturnConnectSidebarSignIn({
  labelClassName,
}: { readonly labelClassName?: string } = {}) {
  if (hasPhoneConnectAccount()) return <PhoneConnectSidebarEntry labelClassName={labelClassName} />;
  if (!hasCloudPublicConfig()) return null;

  return <ConfiguredLecturnConnectSidebarSignIn labelClassName={labelClassName} />;
}

export function LecturnConnectSidebarAvatar() {
  if (!hasCloudPublicConfig()) return null;

  // The account menu stands in for Clerk's popover once several accounts can be signed in.
  return <ConnectAccountMenu />;
}

function ConfiguredLecturnConnectSidebarSignIn({
  labelClassName,
}: {
  readonly labelClassName: string | undefined;
}) {
  const { isLoaded, isSignedIn } = useAuth();
  const loadFailed = useClerkLoadFailed();
  const { openAuthPrompt } = useLecturnConnectAuthPrompt();

  if (loadFailed) {
    return (
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton onClick={retryClerkLoad}>
            <RotateCwIcon />
            <span className={labelClassName}>
              <T>Retry Lecturn Connect</T>
            </span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    );
  }
  if (!isLoaded || isSignedIn) return null;

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton onClick={openAuthPrompt}>
          <LogInIcon />
          <span className={labelClassName}>
            <T>Sign in to Lecturn Connect</T>
          </span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
