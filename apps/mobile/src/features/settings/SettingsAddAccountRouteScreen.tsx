import { T, msg, useGT } from "gt-react-native";
import * as Dialog from "../../components/ui/Dialog";
import { useClerk } from "@clerk/expo";
import { AuthView } from "@clerk/expo/native-components";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useConnectAccounts } from "../cloud/knownAccounts";
import { signOutMobileConnectAccount } from "../cloud/mobileAccountSignOut";
import { useAddConnectAccountGate } from "../cloud/useAddConnectAccountGate";
import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { AppText } from "../../components/ui/AppText";
import { m } from "../../i18n/messages";

export function SettingsAddAccountRouteScreen(props: StaticScreenProps<{ accountId?: string }>) {
  const navigation = useNavigation();
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- pops this route through the navigator when cloud sign-in is not configured
  useEffect(() => {
    if (!hasCloudPublicConfig()) navigation.goBack();
  }, [navigation]);
  return hasCloudPublicConfig() ? (
    <SettingsAddAccountAuthContent expectedAccountId={props.route.params?.accountId} />
  ) : null;
}
export function SettingsAddAccountAuthContent({
  expectedAccountId,
}: {
  readonly expectedAccountId?: string;
}) {
  const gt = useGT();
  const accounts = useConnectAccounts();
  const clerk = useClerk();
  const gate = useAddConnectAccountGate();
  const navigation = useNavigation();
  const [entry, setEntry] = useState<{
    readonly accountIds: ReadonlyArray<string>;
    readonly canAddDifferent: boolean;
  } | null>(null);
  if (
    entry === null &&
    (gate.available ||
      (!!expectedAccountId &&
        accounts.some((account) => account.accountId === expectedAccountId && !account.signedIn)))
  ) {
    setEntry({
      accountIds: accounts.map((account) => account.accountId),
      canAddDifferent: gate.available,
    });
  }
  const settled = useRef(false);
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- closes the route through the navigator and signs out an unexpected Clerk account once sign-in lands
  useEffect(() => {
    if (settled.current || entry === null) return;
    const added = accounts.find(
      (account) => account.signedIn && !entry.accountIds.includes(account.accountId),
    );
    const restored =
      expectedAccountId &&
      accounts.some((account) => account.accountId === expectedAccountId && account.signedIn);
    if (!added && !restored) return;
    settled.current = true;
    if (
      added &&
      expectedAccountId &&
      added.accountId !== expectedAccountId &&
      !entry.canAddDifferent
    ) {
      void signOutMobileConnectAccount(clerk, added.accountId).catch((error) =>
        console.error("Could not reject unexpected account", error),
      );
      Dialog.alert(m(msg("Account not added")), m(msg("Sign in with the account you selected.")));
    }
    navigation.goBack();
  }, [accounts, clerk, expectedAccountId, entry, navigation]);
  return (
    <View className="flex-1 bg-sheet">
      {entry !== null ? (
        <>
          <SafeAreaView edges={["top"]}>
            <View className="border-b border-border px-5 py-3">
              <AppText className="text-center text-sm text-foreground-muted">
                <T>
                  Can't find your verification email? Be sure to check your spam or junk folder for
                  an email from Lecturn.
                </T>
              </AppText>
            </View>
          </SafeAreaView>
          <AuthView isDismissible={false} onHostBack={() => navigation.goBack()} />
        </>
      ) : (
        <AppText className="p-5 text-foreground">
          {gate.reason ?? gt("Adding an account is unavailable.")}
        </AppText>
      )}
    </View>
  );
}
