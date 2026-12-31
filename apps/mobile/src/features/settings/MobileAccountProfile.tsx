import { useAuth, useClerk } from "@clerk/expo";
import { type UserProfileCustomPage, UserProfileView } from "@clerk/expo/native-components";
import { thrownErrorMessage } from "@lecturn/client-runtime/errors";
import { useNavigation } from "@react-navigation/native";
import { msg, useGT } from "gt-react-native";
import { useCallback, useEffect, useState } from "react";
import { View } from "react-native";
import { EmptyState } from "../../components/ui/EmptyState";
import { LoadingScreen } from "../../components/LoadingScreen";
import { m } from "../../i18n/messages";
import {
  mobileProfileOwnerMatches,
  selectMobileProfileAccount,
} from "./mobileAccountProfile.logic";

export function MobileAccountProfile({
  accountId,
  customPages,
}: {
  readonly accountId: string;
  readonly customPages?: UserProfileCustomPage[];
}) {
  const gt = useGT();
  const clerk = useClerk();
  const { isLoaded, userId } = useAuth({ treatPendingAsSignedOut: false });
  const navigation = useNavigation();
  const [selection, setSelection] = useState<{
    readonly accountId: string;
    readonly error: string | null;
  } | null>(null);
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- switches Clerk's active session to this account before the native profile view shows it
  useEffect(() => {
    if (!isLoaded) return;
    let cancelled = false;
    void selectMobileProfileAccount(clerk, accountId).then(
      () => {
        if (!cancelled) setSelection({ accountId, error: null });
      },
      (error: unknown) => {
        if (!cancelled)
          setSelection({
            accountId,
            error: thrownErrorMessage(error, m) ?? m(msg("Could not open this account.")),
          });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [clerk, accountId, isLoaded]);
  const close = useCallback(() => navigation.goBack(), [navigation]);
  if (!isLoaded || selection?.accountId !== accountId)
    return <LoadingScreen message={gt("Opening account…")} messagePlacement="above-spinner" />;
  if (selection.error || !mobileProfileOwnerMatches(accountId, userId, clerk.session?.user?.id))
    return (
      <View className="flex-1 justify-center bg-sheet p-5">
        <EmptyState
          title={gt("Account unavailable")}
          detail={
            selection.error ??
            gt("The selected account is no longer active. Reopen it from Settings to continue.")
          }
          actionLabel={gt("Back to settings")}
          onAction={close}
        />
      </View>
    );
  return (
    <View collapsable={false} className="flex-1 overflow-hidden bg-sheet">
      <UserProfileView
        key={accountId}
        {...(customPages ? { customPages } : {})}
        isDismissible={false}
        onHostBack={close}
      />
    </View>
  );
}
