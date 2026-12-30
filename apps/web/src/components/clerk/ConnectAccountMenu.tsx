import { T, useGT, useMessages } from "gt-react";
import { useProfileStableAccountId } from "../../cloud/useProfileStableAccountId";
import { refreshAccountAppearance } from "../../cloud/accountAppearance";
import { AccountAppearanceDialog } from "./AccountAppearanceDialog";
import { useAuth, useClerk } from "@clerk/react";
import { useAtomValue } from "@effect/atom-react";
import { useLocation } from "@tanstack/react-router";
import { CheckIcon, LogInIcon, LogOutIcon, PlusIcon, PaletteIcon, UserCogIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { connectAccountProfilesAtom } from "../../cloud/connectAccounts";
import { knownConnectAccountsAtom } from "../../cloud/knownAccounts";
import { withActiveAccount } from "../../cloud/withActiveAccount";
import { cn } from "../../lib/utils";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { buildConnectAccountMenu, type ConnectAccountMenuRow } from "./ConnectAccountMenu.logic";
import { CONNECT_PROFILE_PAGES } from "./connectProfilePages";
import { useConnectSignOut } from "./useConnectSignOut";
import { useConnectSignIn } from "./useConnectSignIn";

/** Settings search lands here: the hash opens the menu and the id takes focus. */
const CONNECT_ACCOUNT_MENU_TARGET_ID = "connect-accounts";

function AccountAvatar({
  row,
  className,
}: {
  readonly row: ConnectAccountMenuRow;
  readonly className?: string;
}) {
  return row.imageUrl ? (
    <img
      src={row.imageUrl}
      alt=""
      className={cn("size-6 shrink-0 rounded-full object-cover", className)}
    />
  ) : (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-full bg-muted font-medium text-3xs text-muted-foreground",
        className,
      )}
    >
      {row.initials}
    </span>
  );
}

/**
 * Clerk's profile takes custom pages as mount callbacks. Each mounted element
 * is kept here and filled through a portal, which is what `UserButton` does
 * for its `UserProfilePage` children.
 */
function useConnectProfilePages() {
  const resolveMessage = useMessages();
  const [mounted, setMounted] = useState<ReadonlyMap<string, HTMLDivElement>>(new Map());
  const slot = (key: string) => ({
    mount: (element: HTMLDivElement) => setMounted((current) => new Map(current).set(key, element)),
    unmount: () =>
      setMounted((current) => {
        const next = new Map(current);
        next.delete(key);
        return next;
      }),
  });
  const customPages = CONNECT_PROFILE_PAGES.map(({ label, url }) => {
    const page = slot(`page:${url}`);
    const icon = slot(`icon:${url}`);
    return {
      label: resolveMessage(label),
      url,
      mount: page.mount,
      unmount: page.unmount,
      mountIcon: icon.mount,
      unmountIcon: icon.unmount,
    };
  });

  const portals = CONNECT_PROFILE_PAGES.flatMap(({ url, Icon, render }) => {
    const page = mounted.get(`page:${url}`);
    const icon = mounted.get(`icon:${url}`);
    return [
      page ? createPortal(render(), page, `page:${url}`) : null,
      icon ? createPortal(<Icon className="size-4" />, icon, `icon:${url}`) : null,
    ];
  });
  return { customPages, portals };
}

/**
 * The Connect accounts signed in on this client, in place of Clerk's
 * `UserButton` popover.
 */
export function ConnectAccountMenu() {
  const resolveMessage = useMessages();
  const gt = useGT();
  const clerk = useClerk();
  const { isLoaded, userId: clerkUserId } = useAuth();
  const userId = useProfileStableAccountId(clerkUserId);
  const known = useAtomValue(knownConnectAccountsAtom);
  const profiles = useAtomValue(connectAccountProfilesAtom);
  const { requestSignOutAccount, requestSignOutAll, signOutDialog } = useConnectSignOut();
  const { customPages, portals } = useConnectProfilePages();
  const [open, setOpen] = useState(false);
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null);
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- refreshes the account appearance from Clerk each time the menu opens
  useEffect(() => {
    if (open) void refreshAccountAppearance(clerk);
  }, [clerk, open]);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const hash = useLocation({ select: (location) => location.hash });

  const targeted = hash.replace(/^#/, "") === CONNECT_ACCOUNT_MENU_TARGET_ID;
  const [seenHash, setSeenHash] = useState<string | null>(null);
  if (hash !== seenHash) {
    setSeenHash(hash);
    if (targeted) setOpen(true);
  }
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- focuses the trigger DOM button when the URL hash targets this menu
  useEffect(() => {
    if (targeted) triggerRef.current?.focus();
  }, [targeted]);

  const { gate, authPrompt, addAccount, signInAgainAs } = useConnectSignIn();
  const model = buildConnectAccountMenu(
    {
      knownAccountIds: known.accountIds,
      needsSignIn: known.needsSignIn,
      activeAccountId: userId ?? null,
      profiles,
      gate,
    },
    resolveMessage,
  );

  // Clerk's profile belongs to the active account, so the account is made active to open it.
  const asActive = (accountId: string, run: () => void) =>
    void withActiveAccount(accountId, run).catch((cause: unknown) =>
      toastManager.add({
        type: "error",
        title: gt("Could not switch accounts"),
        description: cause instanceof Error ? cause.message : undefined,
      }),
    );

  if (!isLoaded || model.rows.length === 0) return null;

  const current = model.rows.find((row) => row.active) ?? model.rows[0]!;
  const attention = model.rows.some((row) => row.needsSignIn);

  return (
    <>
      {editingAccountId ? (
        <AccountAppearanceDialog
          key={editingAccountId}
          accountId={editingAccountId}
          profile={profiles.get(editingAccountId)}
          onClose={() => setEditingAccountId(null)}
        />
      ) : null}
      {signOutDialog}
      {authPrompt}
      {portals}
      <Menu open={open} onOpenChange={setOpen}>
        <MenuTrigger
          ref={triggerRef}
          id={CONNECT_ACCOUNT_MENU_TARGET_ID}
          aria-label={
            attention
              ? gt("Lecturn Connect accounts, one needs sign-in")
              : gt("Lecturn Connect accounts")
          }
          render={
            <button
              type="button"
              className="relative rounded-lg p-1 outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-sidebar-row-hover"
            />
          }
        >
          <AccountAvatar row={current} className="size-7 text-xs" />
          {attention ? (
            <span
              aria-hidden="true"
              className="absolute top-0.5 right-0.5 size-2 rounded-full bg-warning ring-2 ring-sidebar"
            />
          ) : null}
        </MenuTrigger>
        <MenuPopup align="end" side="top" className="w-72">
          <MenuGroup>
            <MenuGroupLabel>
              <T>Lecturn Connect accounts</T>
            </MenuGroupLabel>
            {model.rows.map((row) => (
              <MenuSub key={row.accountId}>
                <MenuSubTrigger className="min-h-10 sm:min-h-10">
                  <AccountAvatar row={row} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{row.name}</span>
                    {profiles.get(row.accountId)?.label ? (
                      <span className="block truncate text-muted-foreground text-xs">
                        {profiles.get(row.accountId)?.email}
                      </span>
                    ) : null}
                    {row.needsSignIn ? (
                      <span className="block text-warning text-xs">
                        <T>Needs sign-in</T>
                      </span>
                    ) : null}
                  </span>
                  {row.active ? (
                    <CheckIcon role="img" aria-label={gt("Active account")} className="size-4" />
                  ) : null}
                </MenuSubTrigger>
                <MenuSubPopup className="w-64">
                  {row.canManage ? (
                    <MenuItem
                      onClick={() =>
                        asActive(row.accountId, () => clerk.openUserProfile({ customPages }))
                      }
                    >
                      <UserCogIcon />
                      <T>Manage account</T>
                    </MenuItem>
                  ) : null}
                  {row.canManage ? (
                    <MenuItem
                      onClick={() => {
                        setOpen(false);
                        setEditingAccountId(row.accountId);
                      }}
                    >
                      <PaletteIcon />
                      <T>Label and color</T>
                    </MenuItem>
                  ) : null}
                  {row.canActivate ? (
                    <MenuItem onClick={() => asActive(row.accountId, () => undefined)}>
                      <CheckIcon />
                      <T>Make active</T>
                    </MenuItem>
                  ) : null}
                  {row.needsSignIn ? (
                    <MenuItem onClick={() => signInAgainAs(row.accountId)}>
                      <LogInIcon />
                      <T>Sign in again</T>
                    </MenuItem>
                  ) : null}
                  <MenuItem onClick={() => requestSignOutAccount(row.accountId)}>
                    <LogOutIcon />
                    <span className="min-w-0 truncate">
                      {gt("Sign out of {name}", { name: row.name })}
                    </span>
                  </MenuItem>
                </MenuSubPopup>
              </MenuSub>
            ))}
          </MenuGroup>
          <MenuSeparator />
          {model.addAccount === null ? null : model.addAccount.enabled ? (
            <MenuItem onClick={addAccount}>
              <PlusIcon />
              <T>Add account</T>
            </MenuItem>
          ) : (
            <Tooltip>
              <TooltipTrigger
                render={
                  // Stays focusable and hoverable so the reason can be read.
                  <MenuItem aria-disabled="true" closeOnClick={false} />
                }
              >
                <PlusIcon />
                <span className="min-w-0 flex-1">
                  <span className="block">
                    <T>Add account</T>
                  </span>
                  <span className="sr-only">{model.addAccount.reason}</span>
                </span>
              </TooltipTrigger>
              <TooltipPopup side="left" className="max-w-64">
                {model.addAccount.reason}
              </TooltipPopup>
            </Tooltip>
          )}
          {model.canSignOutAll ? (
            <MenuItem onClick={requestSignOutAll}>
              <LogOutIcon />
              <T>Sign out of all accounts</T>
            </MenuItem>
          ) : null}
        </MenuPopup>
      </Menu>
    </>
  );
}
