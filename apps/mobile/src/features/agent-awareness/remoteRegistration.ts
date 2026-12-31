import { type LiveActivity } from "expo-widgets";
import {
  configureAndroidAgentNotifications,
  clearAndroidAgentNotifications,
} from "./androidNotifications";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { AppState, Platform } from "react-native";
import { msg } from "gt-react-native";
import type { EnvironmentId } from "@lecturn/contracts";
import {
  type RelayDeviceRegistrationRequest,
  type RelayAgentActivitySnapshotResponse,
  type RelayLiveActivityRegistrationRequest,
} from "@lecturn/contracts/relay";
import { findErrorTraceId } from "@lecturn/client-runtime/errors";
import { ManagedRelay } from "@lecturn/client-runtime/relay";
import { relayRouteTarget } from "@lecturn/client-runtime/connection";
import {
  isAtomCommandInterrupted,
  settleAsyncResult,
  squashAtomCommandFailure,
} from "@lecturn/client-runtime/state/runtime";

import { m } from "../../i18n/messages";
import { runtime } from "../../lib/runtime";
import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentServerConfigsAtom } from "../../state/server";
import { MobilePreferencesStore, type Preferences } from "../../persistence/mobile-preferences";
import * as MobileStorage from "../../persistence/mobile-storage";
import {
  clearAgentAwarenessRegistrationRecord,
  loadPreferences,
} from "../../persistence/imperative";
import type { AgentActivityProps } from "../../widgets/AgentActivity";
import {
  combineAgentActivityWidgetSources,
  type AgentActivityWidgetSource,
  withLiveActivityText,
} from "../../widgets/agentActivityWidgetTimeline";
import { publishAgentActivityWidget } from "../../widgets/publishAgentActivityWidget";
import {
  dismissEndedAgentLiveActivities,
  getAgentLiveActivities,
  startAgentLiveActivity,
} from "./agentLiveActivity";
import { resolveCloudPublicConfig } from "../cloud/publicConfig";
import { supportsAgentAwarenessPush } from "./capabilities";
import { makeRelayDeviceRegistrationRequest, resolveApsEnvironment } from "./registrationPayload";

const REMOTE_ACTIVITY_REGISTRATION_RETRY_MS = 15_000;
const NATIVE_PUSH_TOKEN_TIMEOUT_MS = 15_000;

const AgentAwarenessOperation = Schema.Literals([
  "read-notification-permissions",
  "read-native-push-token",
  "read-device-registration-relay-token",
  "read-device-unregistration-relay-token",
  "read-live-activity-registration-relay-token",
  "load-device-registration-identifier",
  "load-device-registration-preferences",
  "load-device-unregistration-identifier",
  "read-live-activity-push-token",
  "load-live-activity-registration-identifier",
  "list-active-live-activities",
  "load-live-activity-prime-preferences",
  "prime-live-activity",
  "load-registration-record",
]);

export class AgentAwarenessOperationError extends Schema.TaggedError<AgentAwarenessOperationError>()(
  "AgentAwarenessOperationError",
  {
    operation: AgentAwarenessOperation,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Agent awareness operation ${this.operation} failed.`;
  }
}

export type AgentAwarenessRegistrationError =
  | AgentAwarenessOperationError
  | ManagedRelay.ManagedRelayClientError;

export type AgentAwarenessRegistrationServices =
  | ManagedRelay.ManagedRelayClient
  | MobileStorage.MobileStorage
  | MobilePreferencesStore;

export type AgentAwarenessRegistrationStatus = "unknown" | "pending" | "registered" | "failed";
const registrationStatusListeners = new Set<() => void>();
// APNs device tokens are shared across owners. Claims must finish in order,
// including membership changes, before another owner can preserve that token.
const registrationMutationLock = Semaphore.makeUnsafe(1);
const activityOwners = new Map<string, string>();
const accountAppearances = new Map<string, { accountLabel: string; accountColor: string }>();
let multiAccountPush = false;
// The Android notification module persists a single delivery identity, and
// configuring a different user clears the previous user's cards. Only the
// primary account (or the legacy single-account registration) claims it.
let androidPrimaryAccountId: string | null = null;
const accounts = new Map<string, ReturnType<typeof makeAccountRegistration>>();
const deviceAccountIds = () => (multiAccountPush ? [...accounts.keys()] : []);
function activityAccountId(activity: LiveActivity<AgentActivityProps>): string | null {
  const native = activity as LiveActivity<AgentActivityProps> & {
    getAccountId?: () => string | null;
  };
  return (
    native.getAccountId?.() ??
    (typeof activity.getId === "function" ? (activityOwners.get(activity.getId()) ?? null) : null)
  );
}
// Match the relay's STALE_AFTER_SECONDS so activities expire even if registration fails.
const LIVE_ACTIVITY_STALE_AFTER_MS = 10 * 60_000;
const liveActivityStaleDate = () => new Date(Date.now() + LIVE_ACTIVITY_STALE_AFTER_MS);
// iOS shows one home-screen widget per device, so it lists every signed-in account.
// Keyed by account id; the legacy single-account registration uses "".
const widgetSources = new Map<string, AgentActivityWidgetSource>();
function publishWidget(): void {
  if (Platform.OS !== "ios") return;
  publishAgentActivityWidget(combineAgentActivityWidgetSources([...widgetSources.values()])).catch(
    (error: unknown) => {
      logRegistrationError("agent activity widget publish failed", error);
    },
  );
}

function logRegistrationError(context: string, error: unknown): void {
  if (!__DEV__) {
    return;
  }
  console.warn(`[agent-awareness] ${context}`, {
    message: error instanceof Error ? error.message : String(error),
    traceId: findErrorTraceId(error),
    error,
  });
}

function makeAccountRegistration(scopeAccountId: string | null) {
  function accountActivities(): ReadonlyArray<LiveActivity<AgentActivityProps>> {
    return getAgentLiveActivities().filter((activity) => {
      const owner = activityAccountId(activity);
      return scopeAccountId === null
        ? owner === null || owner === relayTokenProviderIdentity
        : owner === scopeAccountId;
    });
  }
  function startAccountActivity(
    props: AgentActivityProps,
  ): LiveActivity<AgentActivityProps> | null {
    const identity = scopeAccountId ?? relayTokenProviderIdentity;
    const appearance = identity ? accountAppearances.get(identity) : undefined;
    const activity = startAgentLiveActivity(
      withLiveActivityText(
        {
          ...props,
          ...(identity ? { accountId: identity } : {}),
          ...appearance,
          iosMajorVersion: iosMajorVersion(),
        },
        m,
      ),
      liveActivityStaleDate(),
    );
    if (!activity) return null;
    if (identity && typeof activity.getId === "function")
      activityOwners.set(activity.getId(), identity);
    return activity;
  }
  // Keyed by ActivityKit id: getAgentLiveActivities() wraps the same native activity in a
  // new object on every call. The relay keeps only the latest token, so each activity's
  // reads and registrations run one at a time; a stale read could land after the rotation.
  const activityPushTokenLocks = new Map<string, Semaphore.Semaphore>();
  const activityTokenSubscriptions = new Set<{ remove: () => void }>();
  // Activity tokens the relay recently accepted, by acceptance time. Each accepted
  // registration replays the aggregate (the foreground repair for drifted or orphaned
  // activities), so dedupe only within a short window: bursts collapse, a later foreground
  // still replays. Cleared on sign-out/identity change with the device registration.
  const ACTIVITY_TOKEN_REREGISTER_INTERVAL_MS = 60_000;
  const registeredActivityPushTokens = new Map<string, number>();
  // Refreshes can overlap (sign-in, foreground, retry); only the newest read may
  // repaint, so a slow older response never overwrites newer rows.
  let widgetSnapshotReads = 0;
  let androidDeviceReplayedAt: number | null = null;
  let pushTokenSubscription: { remove: () => void } | null = null;
  let appStateSubscription: { remove: () => void } | null = null;

  function setWidgetSource(source: AgentActivityWidgetSource | null): void {
    if (source) widgetSources.set(scopeAccountId ?? "", source);
    else widgetSources.delete(scopeAccountId ?? "");
    publishWidget();
  }

  // Whether the relay has actually accepted this device's registration. The
  // delivery status and Live Activity toggle reflect this. The notification
  // permission switch separately reflects iOS permission.
  let registrationStatus: AgentAwarenessRegistrationStatus = "unknown";
  let notificationRegistrationEnabled = false;

  function setRegistrationStatus(
    next: AgentAwarenessRegistrationStatus,
    notificationsEnabled = next === "registered" && notificationRegistrationEnabled,
  ): void {
    if (registrationStatus === next && notificationRegistrationEnabled === notificationsEnabled) {
      return;
    }
    registrationStatus = next;
    notificationRegistrationEnabled = notificationsEnabled;
    for (const listener of registrationStatusListeners) {
      listener();
    }
  }

  function getAgentAwarenessRegistrationStatus(): AgentAwarenessRegistrationStatus {
    return registrationStatus;
  }

  // Live Activities can register without an APNs device token. Only an accepted
  // payload containing that token and enabled notifications makes delivery ready.
  function getAgentNotificationRegistrationEnabled(): boolean {
    return registrationStatus === "registered" && notificationRegistrationEnabled;
  }

  let activityRetryCount = 0;
  let activeLiveActivityRegistrationRetry: ReturnType<typeof setTimeout> | null = null;
  let relayTokenProvider: (() => Promise<string | null>) | null = null;
  let relayTokenProviderIdentity: string | null = null;
  let deviceRegistrationGeneration = 0;
  let latestObservedPushToken: string | null = null;
  let activeDeviceRegistration: {
    readonly input: DeviceRegistrationInput;
    operation: Promise<void>;
  } | null = null;
  let pendingDeviceRegistration: {
    readonly input: DeviceRegistrationInput;
    readonly context: string;
  } | null = null;

  interface DeviceRegistrationInput {
    readonly observedPushToken?: string;
  }

  interface RegisterDeviceInput extends DeviceRegistrationInput {
    readonly preferencesOverride?: Partial<Preferences>;
  }

  function mergeAgentAwarenessRegistrationPreferences(
    stored: Preferences,
    override: Partial<Preferences> | undefined,
  ): Preferences {
    return { ...stored, ...override };
  }

  function readRelayConfig(): { readonly url: string } | null {
    const relayUrl = resolveCloudPublicConfig().relay.url;
    if (!relayUrl) {
      return null;
    }

    return { url: relayUrl };
  }

  function canRegisterRemoteLiveActivities(): boolean {
    return Platform.OS === "ios";
  }

  function canRegisterPushNotifications(): boolean {
    return Platform.OS === "ios" || Platform.OS === "android";
  }

  function ownsAndroidAgentNotifications(): boolean {
    return scopeAccountId === null || scopeAccountId === androidPrimaryAccountId;
  }

  function shouldRegisterAgentAwarenessDeviceForProvider(
    previousIdentity: string | null,
    identity: string | undefined,
  ): boolean {
    return identity === undefined || identity !== previousIdentity;
  }

  function setAgentAwarenessRelayTokenProvider(
    provider: (() => Promise<string | null>) | null,
    identity?: string,
  ): void {
    const isExistingIdentity =
      provider !== null &&
      !shouldRegisterAgentAwarenessDeviceForProvider(relayTokenProviderIdentity, identity);
    if (!isExistingIdentity) {
      // Native configure compares the persisted account on cold start. An
      // unset JS identity is a remount, not evidence of a different account.
      if (
        ownsAndroidAgentNotifications() &&
        relayTokenProviderIdentity &&
        identity !== relayTokenProviderIdentity
      ) {
        clearAndroidAgentNotifications();
      }
      if (provider) setWidgetSource({ kind: "loading" });
      androidDeviceReplayedAt = null;
      activityRetryCount = 0;
      deviceRegistrationGeneration++;
      for (const subscription of activityTokenSubscriptions) subscription.remove();
      activityTokenSubscriptions.clear();
      activityPushTokenLocks.clear();
      latestObservedPushToken = null;
      activeDeviceRegistration = null;
      pendingDeviceRegistration = null;
      registeredActivityPushTokens.clear();
      setRegistrationStatus("unknown");
    }
    relayTokenProvider = provider;
    relayTokenProviderIdentity = provider ? (identity ?? null) : null;
    if (!provider) {
      if (ownsAndroidAgentNotifications()) clearAndroidAgentNotifications();
      releaseAgentAwarenessRelayTokenProvider();
      pushTokenSubscription?.remove();
      pushTokenSubscription = null;
      appStateSubscription?.remove();
      appStateSubscription = null;
      if (activeLiveActivityRegistrationRetry) {
        clearTimeout(activeLiveActivityRegistrationRetry);
        activeLiveActivityRegistrationRetry = null;
      }
      // Without a signed-in user the relay can no longer update or end these
      // activities, so they would sit orphaned on the lock screen.
      endLocalLiveActivities("live activity cleanup after cloud sign-out failed");
      setWidgetSource(null);
      setRegistrationStatus("unknown");
      // Sign-out is the only thing that invalidates a stored registration, so the
      // next sign-in re-registers.
      void clearAgentAwarenessRegistrationRecord(scopeAccountId ?? undefined).catch(
        (error: unknown) => {
          logRegistrationError("clear registration record on sign-out failed", error);
        },
      );
      return;
    }
    ensurePushTokenListener();
    ensureAppStateListener();
    runRegistrationInBackground(
      refreshActiveLiveActivityRemoteRegistration(),
      "active live activity registration after cloud sign-in failed",
    );
    if (isExistingIdentity) {
      // Same account re-activating (e.g. Clerk token refresh) normally needs no
      // re-registration — but if the previous attempt never succeeded, this is
      // the only trigger that will retry it before the next cold start.
      if (registrationStatus !== "registered") {
        enqueueDeviceRegistration(
          {},
          "device registration retry after cloud session refresh failed",
        );
      }
      return;
    }
    enqueueDeviceRegistration({}, "device registration after cloud sign-in failed");
  }

  // Detach listeners without the destructive sign-out cleanup: on teardown while still
  // signed in (auth bridge remount), the relay still holds a valid registration that the
  // next mount reuses, so lock-screen activities and the persisted registration stay.
  function stopAndDrain(): Promise<void> {
    const pending = activeDeviceRegistration?.operation ?? Promise.resolve();
    releaseAgentAwarenessRelayTokenProvider();
    return pending;
  }

  function releaseAgentAwarenessRelayTokenProvider(): void {
    for (const subscription of activityTokenSubscriptions) subscription.remove();
    activityTokenSubscriptions.clear();
    activityPushTokenLocks.clear();
    deviceRegistrationGeneration++;
    activeDeviceRegistration = null;
    pendingDeviceRegistration = null;
    androidDeviceReplayedAt = null;
    relayTokenProvider = null;
    relayTokenProviderIdentity = null;
    pushTokenSubscription?.remove();
    pushTokenSubscription = null;
    appStateSubscription?.remove();
    appStateSubscription = null;
    if (activeLiveActivityRegistrationRetry) {
      clearTimeout(activeLiveActivityRegistrationRetry);
      activeLiveActivityRegistrationRetry = null;
    }
  }

  function iosMajorVersion(): number {
    const version = Platform.Version;
    if (typeof version === "number") {
      return Math.floor(version);
    }
    const major = Number.parseInt(version.split(".")[0] ?? "", 10);
    return Number.isFinite(major) ? major : 18;
  }

  const nativePushTokenRegistration = Effect.fn("remoteRegistration.nativePushTokenRegistration")(
    function* (observedPushToken: string | undefined, expectedGeneration: number) {
      const unavailable = {
        notificationsEnabled: false,
        pushToken: null,
        notificationPermissionGranted: false,
      };
      if (!canRegisterPushNotifications() || !supportsAgentAwarenessPush()) {
        return unavailable;
      }
      const permissions = yield* Effect.tryPromise({
        try: () => Notifications.getPermissionsAsync(),
        catch: (cause) =>
          new AgentAwarenessOperationError({
            operation: "read-notification-permissions",
            cause,
          }),
      });
      // Android FCM data delivery is independent of notification presentation permission.
      if (!permissions.granted && Platform.OS !== "android") {
        return unavailable;
      }
      const alertsEnabled =
        permissions.granted &&
        (Platform.OS === "android" && Number(Platform.Version) >= 26
          ? yield* Effect.tryPromise({
              try: () => Notifications.getNotificationChannelAsync("agent-alerts"),
              catch: (cause) =>
                new AgentAwarenessOperationError({
                  operation: "read-notification-permissions",
                  cause,
                }),
            }).pipe(
              Effect.map((channel) => channel?.importance !== Notifications.AndroidImportance.NONE),
              Effect.orElseSucceed(() => false),
            )
          : true);
      // A rotated token only proves the OS issued one; permission can still have
      // been revoked, so it is checked first.
      if (observedPushToken) {
        return {
          notificationsEnabled: alertsEnabled,
          pushToken: observedPushToken,
          notificationPermissionGranted: permissions.granted,
        };
      }
      const observedAtStart = latestObservedPushToken;
      const tokenResult = yield* Effect.tryPromise({
        try: () => Notifications.getDevicePushTokenAsync(),
        catch: (cause) =>
          new AgentAwarenessOperationError({
            operation: "read-native-push-token",
            cause,
          }),
      }).pipe(
        // Native push registration can remain unresolved while iOS waits for connectivity.
        // Let the native listener complete registration later instead of blocking
        // Settings (and the registration queue) indefinitely after permission.
        Effect.timeout(NATIVE_PUSH_TOKEN_TIMEOUT_MS),
        Effect.tapError((error) =>
          Effect.sync(() => {
            logRegistrationError("native push token lookup failed", error);
          }),
        ),
        Effect.match({
          onSuccess: (token) => ({ type: "success" as const, token }),
          onFailure: (error) => ({ type: "failure" as const, error }),
        }),
      );
      const token = tokenResult.type === "success" ? tokenResult.token : null;
      const resolvedToken =
        token?.type === Platform.OS &&
        typeof token.data === "string" &&
        token.data.trim().length > 0
          ? token.data.trim()
          : null;
      // A token listener may finish registration while this native request waits.
      // Never replace its newer accepted token with a timed-out or stale lookup.
      const pushToken =
        expectedGeneration === deviceRegistrationGeneration
          ? latestObservedPushToken !== observedAtStart
            ? (latestObservedPushToken ?? resolvedToken)
            : (resolvedToken ?? latestObservedPushToken)
          : resolvedToken;
      if (!pushToken) {
        // A revoked permission must still reach the relay, with or without a token.
        if (!permissions.granted) return unavailable;
        // Permission has not been revoked. An unavailable token must not overwrite
        // a working relay registration with notifications disabled.
        return yield* new AgentAwarenessOperationError({
          operation: "read-native-push-token",
          cause:
            tokenResult.type === "failure"
              ? tokenResult.error
              : new Error(m(msg("The device did not return a push notification token."))),
        });
      }
      if (expectedGeneration === deviceRegistrationGeneration) latestObservedPushToken = pushToken;
      return {
        notificationsEnabled: alertsEnabled,
        pushToken,
        notificationPermissionGranted: permissions.granted,
      };
    },
  );

  const relayToken = Effect.fn("remoteRegistration.relayToken")(function* (
    operation:
      | "read-device-registration-relay-token"
      | "read-live-activity-registration-relay-token",
  ) {
    const provider = relayTokenProvider;
    if (!provider) {
      return null;
    }
    return yield* Effect.tryPromise({
      try: provider,
      catch: (cause) => new AgentAwarenessOperationError({ operation, cause }),
    });
  });

  // Stable fingerprint of everything the relay stores for this device. When it
  // matches the last accepted registration for the same account, re-registering
  // is a no-op, so a launch that changed nothing skips the request entirely.
  function registrationSignature(body: RelayDeviceRegistrationRequest): string {
    return [
      body.deviceAccountIds?.join(",") ?? "legacy",
      body.accountLabel ?? "",
      body.accountColor ?? "",
      body.deviceId,
      body.pushToken ?? "",
      body.bundleId ?? "",
      body.apsEnvironment ?? "",
      body.appVersion ?? "",
      body.label,
      body.platform,
      body.iosMajorVersion,
      body.androidApiLevel,
      body.preferences.notificationsEnabled,
      body.preferences.liveActivitiesEnabled,
      body.preferences.notifyOnApproval,
      body.preferences.notifyOnInput,
      body.preferences.notifyOnCompletion,
      body.preferences.notifyOnFailure,
    ].join("|");
  }

  const registerDeviceWithRelay = Effect.fn("remoteRegistration.registerDeviceWithRelay")(
    function* (
      body: RelayDeviceRegistrationRequest,
      expectedGeneration: number,
    ): Effect.fn.Return<void, AgentAwarenessRegistrationError, AgentAwarenessRegistrationServices> {
      if (expectedGeneration !== deviceRegistrationGeneration) {
        return;
      }
      const relayConfig = readRelayConfig();
      if (!relayConfig) {
        // Nothing is in flight and nothing can succeed until configuration
        // appears; "pending" would otherwise stick forever.
        setRegistrationStatus("unknown");
        return;
      }
      const token = yield* relayToken("read-device-registration-relay-token");
      if (expectedGeneration !== deviceRegistrationGeneration) {
        return;
      }
      if (!token) {
        setRegistrationStatus("unknown");
        return;
      }

      yield* registrationMutationLock.withPermits(1)(
        Effect.gen(function* () {
          // Skip the request when this account already registered an identical
          // payload; the relay upsert would be a no-op. The record is only cleared on
          // sign-out, so a device stays registered across launches without re-hitting
          // the relay every time the app opens.
          const identity = relayTokenProviderIdentity ?? "";
          const storage = yield* MobileStorage.MobileStorage;
          const persisted = yield* storage
            .loadAgentAwarenessRegistrationRecord(scopeAccountId ?? undefined)
            .pipe(
              Effect.mapError(
                (cause) =>
                  new AgentAwarenessOperationError({
                    operation: "load-registration-record",
                    cause,
                  }),
              ),
              Effect.orElseSucceed(() => null),
            );
          if (expectedGeneration !== deviceRegistrationGeneration) {
            // Signed out while the record loaded — do not resurrect the cleared
            // record or report the previous account's registration as current.
            return;
          }
          const payload = {
            ...body,
            ...((scopeAccountId ?? relayTokenProviderIdentity)
              ? accountAppearances.get((scopeAccountId ?? relayTokenProviderIdentity)!)
              : {}),
            ...(deviceAccountIds().length > 0 ? { deviceAccountIds: deviceAccountIds() } : {}),
          };
          // The relay URL participates so pointing the app at a different relay
          // invalidates the record and re-registers there.
          const signature = `${relayConfig.url}|${registrationSignature(payload)}`;
          // Android registration also silently replays the current card. Collapse
          // foreground bursts, but repair missed pushes on cold start or a return
          // after time away, just like re-registering an iOS activity token.
          const now = yield* Clock.currentTimeMillis;
          const needsAndroidReplay =
            payload.platform === "android" &&
            (androidDeviceReplayedAt === null ||
              now - androidDeviceReplayedAt >= ACTIVITY_TOKEN_REREGISTER_INTERVAL_MS);
          if (
            persisted &&
            persisted.identity === identity &&
            persisted.signature === signature &&
            !needsAndroidReplay
          ) {
            setRegistrationStatus(
              "registered",
              Boolean(payload.pushToken) && payload.preferences.notificationsEnabled,
            );
            return;
          }

          const client = yield* ManagedRelay.ManagedRelayClient;
          yield* client.registerDevice({ clerkToken: token, payload });
          if (expectedGeneration !== deviceRegistrationGeneration) {
            // Signed out while the request was in flight: the sign-out path already
            // reset the status and cleared the record for the next account, so a
            // stale success must not overwrite either.
            return;
          }
          if (payload.platform === "android")
            androidDeviceReplayedAt = yield* Clock.currentTimeMillis;
          setRegistrationStatus(
            "registered",
            Boolean(payload.pushToken) && payload.preferences.notificationsEnabled,
          );
          yield* storage.saveAgentAwarenessRegistrationRecord({ identity, signature }).pipe(
            Effect.catch((error) =>
              Effect.sync(() => {
                logRegistrationError("persist registration record failed", error);
              }),
            ),
          );
        }),
      );
    },
  );

  const unregisterDeviceWithRelay = Effect.fn("remoteRegistration.unregisterDeviceWithRelay")(
    function* (input: {
      readonly deviceId: string;
      readonly tokenProvider: () => Promise<string | null>;
    }): Effect.fn.Return<void, AgentAwarenessRegistrationError, ManagedRelay.ManagedRelayClient> {
      if (!readRelayConfig()) return;
      const token = yield* Effect.tryPromise({
        try: input.tokenProvider,
        catch: (cause) =>
          new AgentAwarenessOperationError({
            operation: "read-device-unregistration-relay-token",
            cause,
          }),
      });
      if (!token) {
        return yield* new AgentAwarenessOperationError({
          operation: "read-device-unregistration-relay-token",
          cause: new Error("That account could not authenticate its device unregistration."),
        });
      }

      const client = yield* ManagedRelay.ManagedRelayClient;
      yield* registrationMutationLock.withPermits(1)(
        client.unregisterDevice({
          clerkToken: token,
          deviceId: input.deviceId,
        }),
      );
    },
  );

  // The environment descriptor advertises whether agent-activity publishes
  // currently leave that server (`capabilities.agentActivityPublishing`). Only
  // an explicit false skips the seed card: older servers omit the capability
  // but may still publish.
  function environmentPublishesAgentActivity(environmentId: EnvironmentId): boolean {
    return (
      appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)?.environment.capabilities
        .agentActivityPublishing !== false
    );
  }

  // The Connect account that owns the environment, read from the connection
  // catalog like the rest of mobile. Non-relay environments belong to no account.
  function environmentOwnerAccountId(environmentId: EnvironmentId): string | null {
    const entry = appAtomRegistry
      .get(environmentCatalog.catalogValueAtom)
      .entries.get(environmentId);
    return (entry && relayRouteTarget(entry)?.accountId) ?? null;
  }

  // Arms the lock-screen card while foregrounded so the token registers immediately; the
  // relay's replay repaints the placeholder seed within seconds. No-ops when a card is
  // armed, and skips environments with publishing disabled, where the seed would sit on
  // "Connecting" forever.
  function armAgentAwarenessLiveActivityForLocalWork(input: {
    readonly environmentId: EnvironmentId;
    readonly threadTitle: string;
    readonly projectTitle: string;
  }): void {
    if (!canRegisterRemoteLiveActivities() || !relayTokenProvider) {
      return;
    }
    if (
      scopeAccountId !== null &&
      environmentOwnerAccountId(input.environmentId) !== scopeAccountId
    )
      return;
    if (!environmentPublishesAgentActivity(input.environmentId)) {
      return;
    }
    const generation = deviceRegistrationGeneration;
    void loadPreferences()
      .catch(() => null)
      .then((preferences) => {
        if (
          generation !== deviceRegistrationGeneration ||
          !relayTokenProvider ||
          preferences?.liveActivitiesEnabled === false
        ) {
          return;
        }
        armAgentAwarenessLiveActivityForLocalWorkNow(input);
      });
  }

  function armAgentAwarenessLiveActivityForLocalWorkNow(input: {
    readonly threadTitle: string;
    readonly projectTitle: string;
  }): void {
    try {
      if (accountActivities().length > 0) {
        return;
      }
      const nowIso = new Date(Date.now()).toISOString();
      const activity = startAccountActivity({
        title: "Lecturn",
        subtitle: m(msg("Agent work in progress")),
        activeCount: 1,
        updatedAt: nowIso,
        activities: [
          {
            environmentId: "",
            threadId: "",
            projectTitle: input.projectTitle,
            threadTitle: input.threadTitle,
            modelTitle: "",
            phase: "starting",
            status: m(msg("Connecting", { $context: "agent status" })),
            updatedAt: nowIso,
            deepLink: "/",
          },
        ],
      });
      if (!activity) {
        return;
      }
      runRegistrationInBackground(
        registerLiveActivityPushToken({ activity }).pipe(Effect.asVoid),
        "live activity arming after local task start failed",
      );
    } catch (error) {
      logRegistrationError("live activity arming failed", error);
    }
  }

  const readAgentActivitySnapshot: () => Effect.Effect<
    RelayAgentActivitySnapshotResponse | null,
    never,
    ManagedRelay.ManagedRelayClient
  > = Effect.fn("remoteRegistration.readAgentActivitySnapshot")(
    function* () {
      if (!readRelayConfig()) return null;
      const token = yield* relayToken("read-live-activity-registration-relay-token");
      if (!token) {
        return null;
      }
      const client = yield* ManagedRelay.ManagedRelayClient;
      return yield* client.getAgentActivitySnapshot({ clerkToken: token });
    },
    Effect.catch((error) =>
      Effect.sync(() => {
        logRegistrationError("agent activity snapshot read failed", error);
        return null;
      }),
    ),
  );

  const registerLiveActivityWithRelay = Effect.fn(
    "remoteRegistration.registerLiveActivityWithRelay",
  )(function* (
    body: RelayLiveActivityRegistrationRequest,
  ): Effect.fn.Return<boolean, AgentAwarenessRegistrationError, ManagedRelay.ManagedRelayClient> {
    if (!readRelayConfig()) return false;
    const generation = deviceRegistrationGeneration;
    const token = yield* relayToken("read-live-activity-registration-relay-token");
    if (generation !== deviceRegistrationGeneration) return false;
    if (!token) {
      return false;
    }

    const client = yield* ManagedRelay.ManagedRelayClient;
    return yield* registrationMutationLock.withPermits(1)(
      Effect.gen(function* () {
        if (generation !== deviceRegistrationGeneration || !relayTokenProvider) return false;
        yield* client.registerLiveActivity({
          clerkToken: token,
          payload: {
            ...body,
            ...(deviceAccountIds().length > 0 ? { deviceAccountIds: deviceAccountIds() } : {}),
          },
        });
        return generation === deviceRegistrationGeneration;
      }),
    );
  });

  function runRegistrationInBackground<E>(
    operation: Effect.Effect<unknown, E, AgentAwarenessRegistrationServices>,
    context: string,
  ): void {
    void (async () => {
      const result = await settleAsyncResult(() => runtime.runPromiseExit(operation));
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        logRegistrationError(context, squashAtomCommandFailure(result));
      }
    })();
  }

  function mergeDeviceRegistrationInput(
    current: DeviceRegistrationInput,
    next: DeviceRegistrationInput,
  ): DeviceRegistrationInput {
    const observedPushToken = next.observedPushToken ?? current.observedPushToken;
    return observedPushToken ? { observedPushToken } : {};
  }

  function registrationAddsInformation(
    current: DeviceRegistrationInput,
    next: DeviceRegistrationInput,
  ): boolean {
    return (
      next.observedPushToken !== undefined && next.observedPushToken !== current.observedPushToken
    );
  }

  function startPendingDeviceRegistration(): void {
    if (activeDeviceRegistration || !pendingDeviceRegistration) {
      return;
    }

    const next = pendingDeviceRegistration;
    pendingDeviceRegistration = null;
    const generation = deviceRegistrationGeneration;
    if (registrationStatus !== "registered") {
      setRegistrationStatus("pending");
    }
    const registration = {
      input: next.input,
      operation: Promise.resolve(),
    };
    activeDeviceRegistration = registration;
    registration.operation = (async () => {
      const result = await settleAsyncResult(() =>
        runtime.runPromiseExit(registerDevice(next.input, generation)),
      );
      if (
        generation === deviceRegistrationGeneration &&
        result._tag === "Failure" &&
        !isAtomCommandInterrupted(result)
      ) {
        // A transient failure on a later refresh (e.g. token rotation) leaves
        // the prior accepted registration intact on the relay, so an already
        // registered device stays "registered" rather than flipping the
        // settings toggles off.
        if (registrationStatus !== "registered") {
          setRegistrationStatus("failed");
        }
        logRegistrationError(next.context, squashAtomCommandFailure(result));
      }
      if (activeDeviceRegistration === registration) {
        activeDeviceRegistration = null;
      }
      startPendingDeviceRegistration();
    })();
  }

  function enqueueDeviceRegistration(input: DeviceRegistrationInput, context: string): void {
    if (
      activeDeviceRegistration &&
      !registrationAddsInformation(activeDeviceRegistration.input, input)
    ) {
      return;
    }

    pendingDeviceRegistration = pendingDeviceRegistration
      ? {
          input: mergeDeviceRegistrationInput(pendingDeviceRegistration.input, input),
          context,
        }
      : { input, context };
    startPendingDeviceRegistration();
  }

  const registerDevice = Effect.fn("remoteRegistration.registerDevice")(function* (
    input: RegisterDeviceInput,
    expectedGeneration: number,
  ): Effect.fn.Return<void, AgentAwarenessRegistrationError, AgentAwarenessRegistrationServices> {
    if (!canRegisterPushNotifications()) {
      return;
    }

    const storage = yield* MobileStorage.MobileStorage;
    const preferencesStore = yield* MobilePreferencesStore;
    const [deviceId, storedPreferences] = yield* Effect.all([
      storage.loadOrCreateAgentAwarenessDeviceId.pipe(
        Effect.mapError(
          (cause) =>
            new AgentAwarenessOperationError({
              operation: "load-device-registration-identifier",
              cause,
            }),
        ),
      ),
      preferencesStore.load.pipe(
        Effect.mapError(
          (cause) =>
            new AgentAwarenessOperationError({
              operation: "load-device-registration-preferences",
              cause,
            }),
        ),
      ),
    ]);
    const preferences = mergeAgentAwarenessRegistrationPreferences(
      storedPreferences,
      input.preferencesOverride,
    );
    if (expectedGeneration !== deviceRegistrationGeneration) return;
    if (relayTokenProvider && relayTokenProviderIdentity && ownsAndroidAgentNotifications()) {
      configureAndroidAgentNotifications(
        deviceId,
        relayTokenProviderIdentity,
        preferences.liveActivitiesEnabled !== false,
      );
    }
    const pushTokenRegistration = yield* nativePushTokenRegistration(
      input?.observedPushToken,
      expectedGeneration,
    );
    const bundleId =
      Platform.OS === "android"
        ? Constants.expoConfig?.android?.package?.trim()
        : Constants.expoConfig?.ios?.bundleIdentifier?.trim();
    yield* registerDeviceWithRelay(
      makeRelayDeviceRegistrationRequest({
        deviceId,
        label:
          Constants.deviceName?.trim() ||
          // oxlint-disable-next-line lecturn/no-untranslated-copy -- device label stored on the relay and shown to every client
          (Platform.OS === "android" ? "Android device" : "iOS device"),
        ...(Platform.OS === "android"
          ? {
              platform: "android" as const,
              androidApiLevel: Number(Platform.Version),
              notificationPermissionGranted: pushTokenRegistration.notificationPermissionGranted,
            }
          : { platform: "ios" as const, iosMajorVersion: iosMajorVersion() }),
        appVersion: Constants.expoConfig?.version,
        ...(bundleId ? { bundleId } : {}),
        ...(Platform.OS === "ios"
          ? { apsEnvironment: resolveApsEnvironment(Constants.expoConfig?.extra?.appVariant) }
          : {}),
        ...(pushTokenRegistration.pushToken ? { pushToken: pushTokenRegistration.pushToken } : {}),
        notificationsEnabled: pushTokenRegistration.notificationsEnabled,
        preferences,
      }),
      expectedGeneration,
    );
  });

  function registerDeviceForCurrentUser(): Effect.Effect<
    void,
    AgentAwarenessRegistrationError,
    AgentAwarenessRegistrationServices
  > {
    // The generation is read when the effect is built, not when it runs, so a
    // sign-out in between cancels this registration.
    return registerDevice({}, deviceRegistrationGeneration);
  }

  function ensurePushTokenListener(): void {
    if (pushTokenSubscription || !canRegisterPushNotifications()) {
      return;
    }

    pushTokenSubscription = Notifications.addPushTokenListener((token) => {
      if (
        token.type === Platform.OS &&
        typeof token.data === "string" &&
        token.data.trim().length > 0
      ) {
        latestObservedPushToken = token.data.trim();
        enqueueDeviceRegistration(
          { observedPushToken: token.data.trim() },
          "native push token rotation registration failed",
        );
      }
    });
  }

  // Re-registering activity tokens on foreground makes the relay replay the aggregate,
  // repairing content that drifted while pushes failed and ending orphaned activities.
  // Deduped by ACTIVITY_TOKEN_REREGISTER_INTERVAL_MS.
  function ensureAppStateListener(): void {
    if (appStateSubscription || !canRegisterPushNotifications()) {
      return;
    }

    appStateSubscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") {
        return;
      }
      activityRetryCount = 0;
      enqueueDeviceRegistration({}, "device foreground registration failed");
      runRegistrationInBackground(
        refreshActiveLiveActivityRemoteRegistration(),
        "active live activity reconciliation after app foreground failed",
      );
    });
  }

  // Binaries built before the native dismissEnded method throw here. Ended cards are dismissed
  // for every account: none of them receives updates any more.
  function dismissEndedLocalLiveActivities(): void {
    try {
      dismissEndedAgentLiveActivities();
    } catch (error) {
      logRegistrationError("ended live activity cleanup failed", error);
    }
  }

  function endLocalLiveActivities(context: string): void {
    if (!canRegisterRemoteLiveActivities()) {
      return;
    }
    dismissEndedLocalLiveActivities();
    try {
      for (const activity of accountActivities()) {
        activity.end("immediate").catch((error: unknown) => {
          logRegistrationError(context, error);
        });
      }
    } catch (error) {
      logRegistrationError(context, error);
    }
  }

  function refreshAgentAwarenessRegistration(): Effect.Effect<
    void,
    never,
    AgentAwarenessRegistrationServices
  > {
    const generation = deviceRegistrationGeneration;
    return registerDeviceForCurrentUser().pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          // Same rationale as the queued path: a failed refresh does not undo an
          // already accepted registration.
          if (generation === deviceRegistrationGeneration && registrationStatus !== "registered") {
            setRegistrationStatus("failed");
          }
          logRegistrationError("device registration refresh failed", error);
        }),
      ),
    );
  }

  function updateAgentAwarenessRegistrationPreferences(
    preferencesOverride: Partial<Preferences>,
  ): Effect.Effect<void, AgentAwarenessRegistrationError, AgentAwarenessRegistrationServices> {
    const generation = deviceRegistrationGeneration;
    return registerDevice({ preferencesOverride }, generation).pipe(
      Effect.tapError((error) =>
        Effect.sync(() => {
          if (generation === deviceRegistrationGeneration && registrationStatus !== "registered") {
            setRegistrationStatus("failed");
          }
          logRegistrationError("device preference registration refresh failed", error);
        }),
      ),
    );
  }

  function __resetAgentAwarenessRemoteRegistrationForTest(): void {
    for (const subscription of activityTokenSubscriptions) subscription.remove();
    activityTokenSubscriptions.clear();
    activityPushTokenLocks.clear();
    pushTokenSubscription?.remove();
    pushTokenSubscription = null;
    appStateSubscription?.remove();
    appStateSubscription = null;
    if (activeLiveActivityRegistrationRetry) {
      clearTimeout(activeLiveActivityRegistrationRetry);
      activeLiveActivityRegistrationRetry = null;
    }
    relayTokenProvider = null;
    relayTokenProviderIdentity = null;
    deviceRegistrationGeneration++;
    latestObservedPushToken = null;
    activeDeviceRegistration = null;
    pendingDeviceRegistration = null;
    registrationStatus = "unknown";
    notificationRegistrationEnabled = false;
    widgetSnapshotReads = 0;
    androidDeviceReplayedAt = null;
    registeredActivityPushTokens.clear();
  }

  const unregisterAgentAwarenessDeviceStrict = Effect.fn(
    "remoteRegistration.unregisterAgentAwarenessDeviceStrict",
  )(function* (
    tokenProvider: () => Promise<string | null>,
  ): Effect.fn.Return<void, AgentAwarenessRegistrationError, AgentAwarenessRegistrationServices> {
    const storage = yield* MobileStorage.MobileStorage;
    const deviceId = yield* storage.loadAgentAwarenessDeviceId.pipe(
      Effect.mapError(
        (cause) =>
          new AgentAwarenessOperationError({
            operation: "load-device-unregistration-identifier",
            cause,
          }),
      ),
    );
    if (!deviceId) {
      return;
    }
    yield* unregisterDeviceWithRelay({ deviceId, tokenProvider });
  });

  function unregisterAgentAwarenessDeviceForCurrentUser(
    tokenProvider: () => Promise<string | null>,
  ): Effect.Effect<void, never, AgentAwarenessRegistrationServices> {
    return unregisterAgentAwarenessDeviceStrict(tokenProvider).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          logRegistrationError("device unregistration failed", error);
        }),
      ),
    );
  }

  const registerLiveActivityPushToken = Effect.fn(
    "remoteRegistration.registerLiveActivityPushToken",
  )(function* (input: {
    readonly activity: LiveActivity<AgentActivityProps>;
  }): Effect.fn.Return<
    boolean,
    AgentAwarenessRegistrationError,
    AgentAwarenessRegistrationServices
  > {
    if (!canRegisterRemoteLiveActivities()) {
      return false;
    }

    const generation = deviceRegistrationGeneration;
    const lock = observeLiveActivityPushTokens(input.activity);
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const activityPushToken = yield* Effect.tryPromise({
          try: () => input.activity.getPushToken(),
          catch: (cause) =>
            new AgentAwarenessOperationError({
              operation: "read-live-activity-push-token",
              cause,
            }),
        });
        if (generation !== deviceRegistrationGeneration || !relayTokenProvider) return false;
        if (!activityPushToken) {
          return false;
        }

        return yield* registerLiveActivityPushTokenValue({ activityPushToken });
      }),
    );
  });

  // iOS can rotate an activity's push token mid-run and the relay keeps pushing to the old
  // one until APNs rejects it, so every activity registers each new token. The listener
  // belongs to this relay identity: releasing it drops the lock for the next identity.
  function observeLiveActivityPushTokens(
    activity: LiveActivity<AgentActivityProps>,
  ): Semaphore.Semaphore {
    const activityId = activity.getId();
    const existing = activityPushTokenLocks.get(activityId);
    if (existing) return existing;
    const lock = Semaphore.makeUnsafe(1);
    activityPushTokenLocks.set(activityId, lock);
    const generation = deviceRegistrationGeneration;
    const subscription = activity.addPushTokenListener((event) => {
      if (!event.pushToken || generation !== deviceRegistrationGeneration || !relayTokenProvider)
        return;
      runRegistrationInBackground(
        lock.withPermit(registerLiveActivityPushTokenValue({ activityPushToken: event.pushToken })),
        "live activity token listener registration failed",
      );
    });
    if (subscription) activityTokenSubscriptions.add(subscription);
    return lock;
  }

  const registerLiveActivityPushTokenValue = Effect.fn(
    "remoteRegistration.registerLiveActivityPushTokenValue",
  )(function* (input: {
    readonly activityPushToken: string;
  }): Effect.fn.Return<
    boolean,
    AgentAwarenessRegistrationError,
    AgentAwarenessRegistrationServices
  > {
    const generation = deviceRegistrationGeneration;
    if (!relayTokenProvider) return false;
    const acceptedAt = registeredActivityPushTokens.get(input.activityPushToken);
    if (
      acceptedAt !== undefined &&
      (yield* Clock.currentTimeMillis) - acceptedAt < ACTIVITY_TOKEN_REREGISTER_INTERVAL_MS
    ) {
      return true;
    }
    const storage = yield* MobileStorage.MobileStorage;
    const deviceId = yield* storage.loadOrCreateAgentAwarenessDeviceId.pipe(
      Effect.mapError(
        (cause) =>
          new AgentAwarenessOperationError({
            operation: "load-live-activity-registration-identifier",
            cause,
          }),
      ),
    );
    const registered = yield* registerLiveActivityWithRelay({
      deviceId,
      activityPushToken: input.activityPushToken,
    });
    if (generation !== deviceRegistrationGeneration || !relayTokenProvider) return false;
    if (registered) {
      registeredActivityPushTokens.set(input.activityPushToken, yield* Clock.currentTimeMillis);
    }
    return registered;
  });

  function scheduleActiveLiveActivityRegistrationRetry(): void {
    if (activeLiveActivityRegistrationRetry || !relayTokenProvider || activityRetryCount >= 3) {
      return;
    }

    activityRetryCount++;
    activeLiveActivityRegistrationRetry = setTimeout(() => {
      activeLiveActivityRegistrationRetry = null;
      runRegistrationInBackground(
        refreshActiveLiveActivityRemoteRegistration(),
        "active live activity token retry failed",
      );
    }, REMOTE_ACTIVITY_REGISTRATION_RETRY_MS);
  }

  const refreshActiveLiveActivityRemoteRegistration = Effect.fn(
    "remoteRegistration.refreshActiveLiveActivityRemoteRegistration",
  )(function* (): Effect.fn.Return<void, never, AgentAwarenessRegistrationServices> {
    if (!canRegisterRemoteLiveActivities() || !relayTokenProvider) {
      return;
    }

    // The home-screen widget has no push path of its own, so every foreground refresh
    // repaints it from one snapshot read. Yields undefined once the account changed or a
    // newer read started, so a stale result is never shown or primed.
    const generation = deviceRegistrationGeneration;
    const isCurrentAccount = () =>
      relayTokenProvider !== null && deviceRegistrationGeneration === generation;
    let read = 0;
    const isNewestRead = () => isCurrentAccount() && read === widgetSnapshotReads;
    const refreshWidget = Effect.gen(function* () {
      // An obsolete refresh must not supersede the current account's read.
      if (!isCurrentAccount()) {
        return undefined;
      }
      read = ++widgetSnapshotReads;
      const snapshot = yield* readAgentActivitySnapshot();
      if (!isNewestRead()) {
        return undefined;
      }
      setWidgetSource(
        snapshot
          ? {
              kind: "snapshot",
              aggregate: snapshot.aggregate,
              ...(relayTokenProviderIdentity ? { accountId: relayTokenProviderIdentity } : {}),
            }
          : { kind: "unavailable" },
      );
      return { snapshot };
    });

    dismissEndedLocalLiveActivities();
    let activities = yield* Effect.try({
      try: () => accountActivities(),
      catch: (cause) =>
        new AgentAwarenessOperationError({
          operation: "list-active-live-activities",
          cause,
        }),
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          logRegistrationError("active live activity lookup failed", error);
          return [] as ReadonlyArray<LiveActivity<AgentActivityProps>>;
        }),
      ),
    );

    // The relay tracks exactly one card per device; if concurrent arming ever
    // produced extras, end them so only one keeps receiving updates.
    const hadActivities = activities.length > 0;
    if (activities.length > 1) {
      for (const extra of activities.slice(1)) {
        extra.end("immediate").catch((error: unknown) => {
          logRegistrationError("duplicate live activity cleanup failed", error);
        });
      }
      activities = activities.slice(0, 1);
    }

    // Activities are only created here, in the foreground, so the update token registers
    // immediately; the relay never remote-starts one (push-to-start wakes are unreliable).
    // The relay is asked what the card would show first, so an idle open never creates an
    // empty card and an armed card starts with the real aggregate.
    if (!hadActivities) {
      const widgetRead = yield* refreshWidget;
      if (!widgetRead) {
        return;
      }
      const { snapshot } = widgetRead;
      const preferencesStore = yield* MobilePreferencesStore;
      const preferences = yield* preferencesStore.load.pipe(
        Effect.mapError(
          (cause) =>
            new AgentAwarenessOperationError({
              operation: "load-live-activity-prime-preferences",
              cause,
            }),
        ),
        Effect.orElseSucceed(() => null),
      );
      // A sign-out, account switch, or newer read during the preference read
      // makes this snapshot stale; priming now could bring old rows back.
      if (!isNewestRead()) {
        return;
      }
      // The toggle defaults to on: an unset preference (fresh install) must
      // prime, so only an explicit false blocks it.
      if (preferences?.liveActivitiesEnabled !== false) {
        // The snapshot and preference reads yield; an arm-on-send may have
        // created the card in the meantime. Re-check so two cards are never started.
        const armedMeanwhile = yield* Effect.try({
          try: () => accountActivities(),
          catch: () => [] as ReadonlyArray<LiveActivity<AgentActivityProps>>,
        }).pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<LiveActivity<AgentActivityProps>>));
        if (armedMeanwhile.length > 0) {
          activities = [...armedMeanwhile];
        } else if (snapshot?.aggregate && snapshot.aggregate.activeCount > 0) {
          const aggregate = snapshot.aggregate;
          const primed = yield* Effect.try({
            try: () =>
              startAccountActivity({
                title: aggregate.title,
                subtitle: aggregate.subtitle,
                activeCount: aggregate.activeCount,
                updatedAt: aggregate.updatedAt,
                activities: aggregate.activities,
              }),
            catch: (cause) =>
              new AgentAwarenessOperationError({
                operation: "prime-live-activity",
                cause,
              }),
          }).pipe(
            Effect.catch((error) =>
              Effect.sync(() => {
                logRegistrationError("live activity priming failed", error);
                return null;
              }),
            ),
          );
          if (primed) {
            activities = [primed];
          }
        }
      }
    }

    const registrationResults = yield* Effect.forEach(activities, (activity) =>
      registerLiveActivityPushToken({ activity }).pipe(
        Effect.map((registered) => !registered),
        Effect.catch((error) =>
          Effect.sync(() => {
            logRegistrationError("active live activity token registration failed", error);
            return true;
          }),
        ),
      ),
    );

    if (registrationResults.some(Boolean)) {
      scheduleActiveLiveActivityRegistrationRetry();
    }

    // An existing card keeps its push token registered without waiting on the
    // relay; the widget still repaints afterwards.
    if (hadActivities) {
      yield* refreshWidget;
    }
  });

  return {
    refreshActiveLiveActivityRemoteRegistration,
    stopAndDrain,
    getAgentAwarenessRegistrationStatus,
    getAgentNotificationRegistrationEnabled,
    setAgentAwarenessRelayTokenProvider,
    releaseAgentAwarenessRelayTokenProvider,
    refreshAgentAwarenessRegistration,
    updateAgentAwarenessRegistrationPreferences,
    __resetAgentAwarenessRemoteRegistrationForTest,
    unregisterAgentAwarenessDeviceForCurrentUser,
    unregisterAgentAwarenessDeviceStrict,
    registerLiveActivityPushToken,
    armAgentAwarenessLiveActivityForLocalWork,
  };
}

const legacy = makeAccountRegistration(null);
const registrations = () => (accounts.size > 0 ? [...accounts.values()] : [legacy]);
export const setAgentAwarenessRelayTokenProvider = legacy.setAgentAwarenessRelayTokenProvider;
export const releaseAgentAwarenessRelayTokenProvider =
  legacy.releaseAgentAwarenessRelayTokenProvider;
export const refreshActiveLiveActivityRemoteRegistration = () =>
  Effect.forEach(registrations(), (state) =>
    state.refreshActiveLiveActivityRemoteRegistration(),
  ).pipe(Effect.asVoid);
export const unregisterAgentAwarenessDeviceForCurrentUser =
  legacy.unregisterAgentAwarenessDeviceForCurrentUser;
export function subscribeAgentAwarenessRegistrationStatus(listener: () => void): () => void {
  registrationStatusListeners.add(listener);
  return () => {
    registrationStatusListeners.delete(listener);
  };
}
export function getAgentAwarenessRegistrationStatus(): AgentAwarenessRegistrationStatus {
  const statuses = registrations().map((state) => state.getAgentAwarenessRegistrationStatus());
  if (statuses.every((status) => status === "registered")) return "registered";
  if (statuses.some((status) => status === "failed")) return "failed";
  return statuses.some((status) => status === "pending") ? "pending" : "unknown";
}
export const getAgentNotificationRegistrationEnabled = () =>
  registrations().every((state) => state.getAgentNotificationRegistrationEnabled());
export function syncAgentAwarenessAccounts(
  providers: ReadonlyMap<string, () => Promise<string | null>>,
  primaryId: string | null,
  supported: boolean,
): void {
  legacy.releaseAgentAwarenessRelayTokenProvider();
  if (accounts.size === 0 && Platform.OS === "ios") {
    try {
      // Native cards survive process restarts, while the in-memory map does not.
      // This is an authoritative signed-in set, including secondary accounts on
      // older relays that currently register only the primary account.
      for (const activity of getAgentLiveActivities()) {
        const owner = activityAccountId(activity);
        if (owner === null || !providers.has(owner)) {
          void activity.end("immediate").catch(() => {});
          if (owner !== null) void clearAgentAwarenessRegistrationRecord(owner).catch(() => {});
        }
      }
    } catch {
      /* Activities may be unavailable during startup. */
    }
  }
  multiAccountPush = supported;
  const previousAndroidPrimaryAccountId = androidPrimaryAccountId;
  androidPrimaryAccountId = primaryId;
  // No account can own Android delivery anymore. A new primary instead
  // reconfigures (and thereby resets) the native identity on registration.
  if (previousAndroidPrimaryAccountId !== null && (primaryId === null || !providers.has(primaryId)))
    clearAndroidAgentNotifications();
  const allowed = supported
    ? providers
    : new Map([...providers].filter(([id]) => id === primaryId));
  const changed = [...accounts.keys()].join("|") !== [...allowed.keys()].join("|");
  for (const [id, state] of accounts) {
    if (!allowed.has(id)) {
      state.releaseAgentAwarenessRelayTokenProvider();
      accounts.delete(id);
      // Session revocation/expiry can bypass Lecturn's explicit sign-out flow.
      // Retire only that owner's cards without requiring its lost credential.
      try {
        for (const activity of getAgentLiveActivities())
          if (activityAccountId(activity) === id) void activity.end("immediate").catch(() => {});
      } catch {
        /* Native activities may be unavailable during teardown. */
      }
      void clearAgentAwarenessRegistrationRecord(id).catch(() => {});
    }
  }
  let widgetChanged = allowed.size === 0;
  for (const id of widgetSources.keys())
    if (!allowed.has(id)) widgetChanged = widgetSources.delete(id) || widgetChanged;
  if (widgetChanged) publishWidget();
  // Populate the complete set before any first registration claims the shared token.
  for (const id of allowed.keys())
    if (!accounts.has(id)) accounts.set(id, makeAccountRegistration(id));
  for (const [id, provider] of allowed) {
    const state = accounts.get(id)!;
    state.setAgentAwarenessRelayTokenProvider(provider, id);
    if (changed) void runtime.runPromiseExit(state.refreshAgentAwarenessRegistration());
  }
  if (changed) for (const listener of registrationStatusListeners) listener();
}
export function setAgentAwarenessAccountAppearance(
  accountId: string,
  accountLabel: string,
  accountColor: string,
): void {
  const previous = accountAppearances.get(accountId);
  accountAppearances.set(accountId, { accountLabel, accountColor });
  if (previous?.accountLabel !== accountLabel || previous.accountColor !== accountColor) {
    const state = accounts.get(accountId);
    if (state) void runtime.runPromiseExit(state.refreshAgentAwarenessRegistration());
  }
}
export function releaseAgentAwarenessAccounts(): void {
  for (const state of accounts.values()) state.releaseAgentAwarenessRelayTokenProvider();
  accounts.clear();
  legacy.releaseAgentAwarenessRelayTokenProvider();
}
export const unregisterAgentAwarenessAccount = Effect.fn(
  "remoteRegistration.unregisterAgentAwarenessAccount",
)(function* (accountId: string, provider: () => Promise<string | null>) {
  const state = accounts.get(accountId);
  // Invalidate in-flight work before sending the unregister request.
  const drain = state?.stopAndDrain();
  accounts.delete(accountId);
  if (widgetSources.delete(accountId)) publishWidget();
  if (accountId === androidPrimaryAccountId) {
    androidPrimaryAccountId = null;
    clearAndroidAgentNotifications();
  }
  if (drain) yield* Effect.promise(() => drain);
  const activities = yield* Effect.try({
    try: () => getAgentLiveActivities(),
    catch: (cause) =>
      new AgentAwarenessOperationError({ operation: "list-active-live-activities", cause }),
  }).pipe(Effect.orElseSucceed(() => []));
  for (const activity of activities)
    if (activityAccountId(activity) === accountId)
      yield* Effect.promise(() => activity.end("immediate").catch(() => {}));
  yield* Effect.promise(() => clearAgentAwarenessRegistrationRecord(accountId).catch(() => {}));
  yield* (state ?? legacy)
    .unregisterAgentAwarenessDeviceStrict(provider)
    .pipe(
      Effect.ensuring(
        Effect.forEach([...accounts.values()], (remaining) =>
          remaining.refreshAgentAwarenessRegistration(),
        ),
      ),
    );
});
export function armAgentAwarenessLiveActivityForLocalWork(
  input: Parameters<typeof legacy.armAgentAwarenessLiveActivityForLocalWork>[0],
): void {
  for (const state of registrations()) state.armAgentAwarenessLiveActivityForLocalWork(input);
}
export const refreshAgentAwarenessRegistration = () =>
  Effect.forEach(registrations(), (state) => state.refreshAgentAwarenessRegistration()).pipe(
    Effect.asVoid,
  );
export const updateAgentAwarenessRegistrationPreferences = (preferences: Partial<Preferences>) =>
  Effect.forEach(registrations(), (state) =>
    state.updateAgentAwarenessRegistrationPreferences(preferences),
  ).pipe(Effect.asVoid);
export function registerLiveActivityPushToken(
  input: Parameters<typeof legacy.registerLiveActivityPushToken>[0],
) {
  const accountId = activityAccountId(input.activity);
  return (
    (accountId
      ? accounts.get(accountId)
      : accounts.size === 0
        ? legacy
        : undefined
    )?.registerLiveActivityPushToken(input) ?? Effect.succeed(false)
  );
}
export function __resetAgentAwarenessRemoteRegistrationForTest(): void {
  for (const state of registrations()) state.__resetAgentAwarenessRemoteRegistrationForTest();
  legacy.__resetAgentAwarenessRemoteRegistrationForTest();
  accounts.clear();
  activityOwners.clear();
  accountAppearances.clear();
  widgetSources.clear();
  registrationStatusListeners.clear();
  multiAccountPush = false;
  androidPrimaryAccountId = null;
}
