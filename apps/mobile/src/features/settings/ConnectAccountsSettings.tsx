import { useGT, useMessages } from "gt-react-native";
import * as Dialog from "../../components/ui/Dialog";
import { useClerk } from "@clerk/expo";
import { useNavigation } from "@react-navigation/native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { thrownErrorMessage } from "@lecturn/client-runtime/errors";
import { accountTintColor } from "@lecturn/shared/accountTint";
import { AppText as Text } from "../../components/ui/AppText";
import { useConnectAccounts } from "../cloud/knownAccounts";
import { useAddConnectAccountGate } from "../cloud/useAddConnectAccountGate";
import { signOutMobileConnectAccount } from "../cloud/mobileAccountSignOut";
import { selectMobileProfileAccount } from "./mobileAccountProfile.logic";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsRow } from "./components/SettingsRow";

export function ConnectAccountsSettings({
  selectedAccountId,
  onSelect,
}: {
  readonly selectedAccountId: string | null;
  readonly onSelect: (accountId: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const accounts = useConnectAccounts();
  const gate = useAddConnectAccountGate();
  const clerk = useClerk();
  const navigation = useNavigation();
  const [busy, setBusy] = useState<string | null>(null);
  const openProfile = async (accountId: string) => {
    setBusy(accountId);
    await (async () => {
      await selectMobileProfileAccount(clerk, accountId);
      navigation.navigate("SettingsAuth", { accountId });
    })()
      .catch((error: unknown) => {
        Dialog.alert(
          gt("Could not open account"),
          thrownErrorMessage(error, m) ?? gt("Try again."),
        );
      })
      .finally(() => {
        setBusy(null);
      });
  };
  const signOut = (accountId: string, label: string) =>
    Dialog.alert(
      gt("Sign out of {label}?", { label }),
      gt(
        "This account's connected environments will be removed from this device. Other accounts remain signed in.",
      ),
      [
        { text: gt("Cancel"), style: "cancel" },
        {
          text: gt("Sign out"),
          style: "destructive",
          onPress: () => {
            setBusy(accountId);
            void signOutMobileConnectAccount(clerk, accountId)
              .then(
                ({ unregisterFailed }) => {
                  if (unregisterFailed)
                    Dialog.alert(
                      gt("Signed out"),
                      gt(
                        "This device could not unregister while offline. Push registration will be corrected the next time it connects.",
                      ),
                    );
                },
                (error: unknown) =>
                  Dialog.alert(
                    gt("Could not sign out"),
                    thrownErrorMessage(error, m) ?? gt("Try again."),
                  ),
              )
              .finally(() => setBusy(null));
          },
        },
      ],
    );
  return (
    <SettingsSection title={gt("Connect accounts")}>
      {accounts.map((account) => (
        <View key={account.accountId} className="gap-1 px-4 py-3">
          <Pressable
            accessibilityRole="radio"
            accessibilityState={{ checked: selectedAccountId === account.accountId }}
            onPress={() => onSelect(account.accountId)}
            className="min-h-11 flex-row items-center gap-2"
          >
            <View
              style={{
                backgroundColor: accountTintColor(account.preset),
                width: 9,
                height: 9,
                borderRadius: 5,
              }}
            />
            <View className="flex-1">
              <Text className="font-semibold text-foreground">
                {account.label}
                {selectedAccountId === account.accountId ? " ✓" : ""}
              </Text>
              <Text className="text-sm text-foreground-muted">
                {account.email || account.accountId}
              </Text>
            </View>
          </Pressable>
          {account.signedIn ? (
            <SettingsRow
              icon="person.crop.circle"
              label={gt("Manage account")}
              disabled={busy !== null}
              onPress={() => {
                void openProfile(account.accountId);
              }}
            />
          ) : (
            <SettingsRow
              icon="person.crop.circle"
              label={gt("Sign in again")}
              onPress={() =>
                navigation.navigate("SettingsAddAccount", { accountId: account.accountId })
              }
            />
          )}
          <Pressable
            accessibilityRole="button"
            disabled={busy !== null}
            onPress={() => signOut(account.accountId, account.label)}
            className="min-h-11 justify-center"
          >
            <Text className="text-sm text-foreground-muted">
              {busy === account.accountId ? gt("Signing out…") : gt("Sign out")}
            </Text>
          </Pressable>
        </View>
      ))}
      <SettingsRow
        icon="plus"
        label={accounts.length === 0 ? gt("Sign in") : gt("Add account")}
        disabled={!gate.available}
        onPress={() => navigation.navigate("SettingsAddAccount", {})}
      />
      {gate.reason ? (
        <Text className="px-4 pb-3 text-sm text-foreground-muted">{gate.reason}</Text>
      ) : null}
    </SettingsSection>
  );
}
