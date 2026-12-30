import { useMessages } from "gt-react-native";
import { useListedThreadShells } from "../../state/entities";
import { accountAttention } from "./accountSections";
import { useAtomValue } from "@effect/atom-react";
import { accountOwnerTarget } from "@lecturn/client-runtime/connection";
import { relayAccountByEnvironmentId } from "@lecturn/client-runtime/relay";
import { useMemo } from "react";
import { environmentCatalog } from "../../connection/catalog";
import type { Atom } from "effect/reactivity";
import { appAtomRegistry } from "../../state/atom-registry";
import { knownConnectAccountsAtom, useConnectAccounts } from "../cloud/knownAccounts";
import type { AccountSectionContext } from "./accountSections";

function accountSectionsOf(
  accounts: AccountSectionContext["accounts"],
  catalog: Atom.Type<typeof environmentCatalog.catalogValueAtom>,
): AccountSectionContext | undefined {
  return accounts.length > 1
    ? {
        accounts,
        // Capture-only: synthetic accounts own the fixture's environments by position.
        owners: accounts[0]?.accountId.startsWith("showcase-")
          ? new Map([...catalog.entries.keys()].map((id, index) => [String(id), index === 0 ? "showcase-a" : "showcase-b"]))
          : relayAccountByEnvironmentId([...catalog.entries.values()].map(accountOwnerTarget)),
      }
    : undefined;
}

export function useAccountSections(): AccountSectionContext | undefined {
  const accounts = useConnectAccounts();
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  return useMemo(() => accountSectionsOf(accounts, catalog), [accounts, catalog]);
}

/** The same sections read once, for a press handler that must not subscribe. */
export function currentAccountSections(): AccountSectionContext | undefined {
  return accountSectionsOf(
    appAtomRegistry.get(knownConnectAccountsAtom),
    appAtomRegistry.get(environmentCatalog.catalogValueAtom),
  );
}

export function useAccountAttention(context: AccountSectionContext | undefined) {
  const messages = useMessages();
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
            messages,
          ),
        ]) ?? [],
      ),
    [context, threads, messages],
  );
}
