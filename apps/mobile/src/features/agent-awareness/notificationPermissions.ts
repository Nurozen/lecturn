import * as Notifications from "expo-notifications";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Platform } from "react-native";
import { msg } from "gt-react-native";

import { m } from "../../i18n/messages";

export type NotificationPermissionResult =
  | { readonly type: "unsupported" }
  | { readonly type: "granted" }
  | { readonly type: "denied"; readonly canAskAgain: boolean };

export class NotificationPermissionReadError extends Schema.TaggedError<NotificationPermissionReadError>()(
  "NotificationPermissionReadError",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return m(msg("Failed to read notification permissions."));
  }
}

export class NotificationPermissionRequestError extends Schema.TaggedError<NotificationPermissionRequestError>()(
  "NotificationPermissionRequestError",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return m(msg("Failed to request notification permissions."));
  }
}

export const requestAgentNotificationPermission: Effect.Effect<
  NotificationPermissionResult,
  NotificationPermissionReadError | NotificationPermissionRequestError
> = Effect.gen(function* () {
  if (Platform.OS !== "ios" && Platform.OS !== "android") {
    return { type: "unsupported" };
  }

  if (Platform.OS === "android") {
    yield* Effect.tryPromise({
      try: () =>
        Notifications.setNotificationChannelAsync("agent-alerts", {
          name: m(msg("Agent alerts")),
          importance: Notifications.AndroidImportance.HIGH,
        }),
      catch: (cause) => new NotificationPermissionRequestError({ cause }),
    });
  }

  const existing = yield* Effect.tryPromise({
    try: () => Notifications.getPermissionsAsync(),
    catch: (cause) => new NotificationPermissionReadError({ cause }),
  });
  if (existing.granted) {
    return { type: "granted" };
  }

  if (!existing.canAskAgain) {
    return { type: "denied", canAskAgain: false };
  }

  const requested = yield* Effect.tryPromise({
    try: () =>
      Notifications.requestPermissionsAsync({
        ios: {
          allowAlert: true,
          allowBadge: true,
          allowSound: true,
        },
      }),
    catch: (cause) => new NotificationPermissionRequestError({ cause }),
  });
  return requested.granted
    ? { type: "granted" }
    : { type: "denied", canAskAgain: requested.canAskAgain };
});

export class NotificationSetupTimeoutError extends Schema.TaggedError<NotificationSetupTimeoutError>()(
  "NotificationSetupTimeoutError",
  {},
) {
  override get message(): string {
    return m(
      msg("Notification setup is taking too long. Check your internet connection and try again."),
    );
  }
}

// Update the permission UI before waiting for APNs or the relay. Permission is
// controlled by iOS; successful remote registration is a separate delivery state.
export function enableAgentNotifications<E, R>(
  register: Effect.Effect<void, E, R>,
  onPermissionGranted: () => void,
) {
  return requestAgentNotificationPermission.pipe(
    Effect.tap((permission) => {
      if (permission.type !== "granted") return Effect.void;
      return Effect.sync(onPermissionGranted).pipe(
        Effect.andThen(
          register.pipe(
            Effect.timeoutOrElse({
              duration: "30 seconds",
              orElse: () => Effect.fail(new NotificationSetupTimeoutError()),
            }),
          ),
        ),
      );
    }),
  );
}
