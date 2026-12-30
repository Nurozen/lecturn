import { T, useGT } from "gt-react-native";
import * as SecureStore from "expo-secure-store";
import { useAuth } from "@clerk/expo";
import {
  createTeamsClient,
  selectTeam,
  selectedTeam,
  subscribeTeamSelection,
} from "@lecturn/client-runtime/relay";
import type { RelayTeamOrganization } from "@lecturn/contracts";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Pressable, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { resolveCloudPublicConfig } from "./publicConfig";

import { useConnectAccounts } from "./knownAccounts";
import { sessionRelayTokenReader } from "./sessionRelayTokenReader";

/** Native companion: account selection and access status, without purchase links. */
export function TeamSelector(props: { readonly accountId?: string | null } = {}) {
  const gt = useGT();
  const auth = useAuth();
  const accounts = useConnectAccounts();
  const userId = props.accountId === undefined ? auth.userId : props.accountId;
  const sessionId = auth.sessionId;
  const isSignedIn =
    props.accountId === undefined
      ? auth.isSignedIn
      : accounts.some((account) => account.accountId === userId && account.signedIn);
  const tokenProvider = sessionRelayTokenReader({ userId, sessionId, isSignedIn });
  const selected = useSyncExternalStore(
    subscribeTeamSelection,
    () => selectedTeam(userId),
    () => null,
  );
  const [result, setResult] = useState<{
    userId: string;
    organizations: readonly RelayTeamOrganization[];
  } | null>(null);
  const [error, setError] = useState(false);
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- loads the account's teams from the relay and restores its SecureStore selection, ignoring late replies
  useEffect(() => {
    let disposed = false;
    // oxlint-disable-next-line react/set-state-in-effect -- A new account or client clears the last load's failure as its teams request starts.
    setError(false);
    if (isSignedIn && userId) {
      try {
        const saved = SecureStore.getItem(`lecturn.team.${userId}`);
        if (saved) selectTeam(userId, saved);
      } catch {
        /* Session-only selection when storage is unavailable. */
      }
    }
    if (isSignedIn && userId)
      void createTeamsClient({
        relayUrl: resolveCloudPublicConfig().relay.url ?? "",
        getToken: tokenProvider,
      })
        .list()
        .then(
          (value) => {
            if (disposed) return;
            setResult({ userId, organizations: value.organizations });
            if (
              selectedTeam(userId) &&
              !value.organizations.some((org) => org.organizationId === selectedTeam(userId))
            )
              selectTeam(userId, null);
          },
          () => {
            if (!disposed) setError(true);
          },
        );
    return () => {
      disposed = true;
    };
  }, [tokenProvider, isSignedIn, userId]);
  if (!isSignedIn || !userId) return null;
  const organizations = result?.userId === userId ? result.organizations : [];
  const organization = organizations.find((org) => org.organizationId === selected);
  return (
    <View className="gap-2 px-2 py-2">
      <Text className="text-sm font-medium text-foreground">
        <T context="the account used for Lecturn Connect">Connect account</T>
      </Text>
      {[
        { id: null, name: gt("Personal", { $context: "personal account, not an organization" }) },
        ...organizations.map((org) => ({ id: org.organizationId, name: org.name })),
      ].map((option) => (
        <Pressable
          key={option.id ?? "personal"}
          accessibilityRole="radio"
          accessibilityState={{ checked: selected === option.id }}
          className="min-h-11 justify-center rounded-lg border border-border px-3 py-2"
          onPress={() => {
            selectTeam(userId, option.id);
            void (
              option.id
                ? SecureStore.setItemAsync(`lecturn.team.${userId}`, option.id)
                : SecureStore.deleteItemAsync(`lecturn.team.${userId}`)
            ).catch(() => {});
          }}
        >
          <Text className="text-sm text-foreground">
            {selected === option.id ? "✓ " : ""}
            {option.name}
          </Text>
        </Pressable>
      ))}
      <Text className="text-sm text-foreground-muted">
        {error
          ? gt("Could not check team access. Reopen Settings to try again.")
          : organization
            ? organization.hasAccess
              ? gt("Connect provided by {name}.", { name: organization.name })
              : gt("Company Connect access is not active. Contact your administrator.")
            : gt("Using your personal Connect account.")}
      </Text>
      {organization && (
        <Text className="text-sm text-foreground-muted">
          {organization.policy.allowedProviders
            ? gt("Managed by {name}: {providers}.", {
                name: organization.name,
                providers: organization.policy.allowedProviders.join(", "),
              })
            : gt("Managed by {name}: all providers allowed.", { name: organization.name })}{" "}
          {organization.policy.publishAgentActivity
            ? gt("Agent activity allowed.")
            : gt("Agent activity disabled.")}{" "}
          <T>Your environments remain private.</T>
        </Text>
      )}
    </View>
  );
}
