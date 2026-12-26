import { useListedThreadShells } from "../../state/entities";
import { accountAttention } from "./accountSections";
import { useAtomValue } from "@effect/atom-react";
import { accountOwnerTarget } from "@lecturn/client-runtime/connection";
import { relayAccountByEnvironmentId } from "@lecturn/client-runtime/relay";
import { useMemo } from "react";
import { environmentCatalog } from "../../connection/catalog";
import { useConnectAccounts } from "../cloud/knownAccounts";
import type { AccountSectionContext } from "./accountSections";
export function useAccountSections(): AccountSectionContext | undefined {
  const accounts = useConnectAccounts();
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  return useMemo(
    () =>
      accounts.length > 1
        ? {
            accounts,
            // Capture-only: synthetic accounts own the fixture's environments by position.
            owners: accounts[0]?.accountId.startsWith("showcase-")
              ? new Map([...catalog.entries.keys()].map((id, index) => [String(id), index === 0 ? "showcase-a" : "showcase-b"]))
              : relayAccountByEnvironmentId([...catalog.entries.values()].map(accountOwnerTarget)),
          }
        : undefined,
    [accounts, catalog],
  );
}

export function useAccountAttention(context: AccountSectionContext | undefined) {
  const threads = useListedThreadShells();
  return useMemo(
    () =>
      new Map(
        context?.accounts.map((account) => [
          account.accountId,
          accountAttention(
            threads.filter(
              (thread) =>
                !thread.archivedAt &&
                context.owners.get(thread.environmentId) === account.accountId,
            ),
          ),
        ]) ?? [],
      ),
    [context, threads],
  );
}
