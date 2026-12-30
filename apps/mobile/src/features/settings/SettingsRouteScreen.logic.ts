import { msg } from "gt-react-native";

import { m, type MessageResolver } from "../../i18n/messages";

export function resolveAgentAwarenessPlatformPresentation(
  platform: string,
  resolve: MessageResolver = m,
): {
  readonly supported: boolean;
  readonly subtitle: string | undefined;
} {
  return platform === "ios" || platform === "android"
    ? { supported: true, subtitle: undefined }
    : { supported: false, subtitle: resolve(msg("Unavailable on this platform")) };
}

/** First sign-in works on older relays; only adding another iOS account needs push fan-out. */
export function mobileAccountAdditionAllowed(input: {
  readonly loaded: boolean;
  readonly accountCount: number;
  readonly sharedGateAvailable: boolean;
  readonly catalogReady: boolean;
  readonly platform: string;
  readonly multiAccountPush: boolean;
}): boolean {
  return (
    input.loaded &&
    (input.accountCount === 0 ||
      (input.sharedGateAvailable &&
        input.catalogReady &&
        (input.platform !== "ios" || input.multiAccountPush)))
  );
}
