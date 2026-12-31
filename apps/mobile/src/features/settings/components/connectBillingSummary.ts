import { msg } from "gt-react-native";
import type { MessageResolver } from "../../../i18n/messages";
import type { RelayBillingStatus } from "@lecturn/contracts";

export function connectBillingSummary(
  status: RelayBillingStatus,
  resolve: MessageResolver,
  now = Date.now(),
) {
  const expiry = status.accessUntil ? Date.parse(status.accessUntil) : NaN;
  const expired = Number.isFinite(expiry) && expiry <= now;
  const unavailable = status.state === "unavailable" || status.accessReason === "unavailable";
  const active =
    status.hasAccess &&
    !expired &&
    !unavailable &&
    status.state !== "disabled" &&
    status.accessReason !== "suspended";
  const label = unavailable
    ? resolve(msg("Connect status unavailable"))
    : status.accessReason === "suspended"
      ? resolve(msg("Connect access suspended"))
      : status.state === "disabled"
        ? resolve(msg("Connect status is not enabled"))
        : active
          ? status.accessReason === "grant"
            ? resolve(msg("Complimentary Connect access active"))
            : resolve(msg("Connect access active"))
          : resolve(msg("Connect access is not active"));
  return {
    label,
    quota: unavailable
      ? null
      : resolve(
          msg(
            "{used} of {limit, plural, one {{limit} managed environment used} other {{limit} managed environments used}}",
            {
              used: status.quota.used,
              limit: status.quota.limit,
            },
          ),
        ),
    expiry:
      active && Number.isFinite(expiry)
        ? resolve(
            msg("Access through {date}", {
              date: new Date(expiry).toLocaleDateString(undefined, {
                year: "numeric",
                month: "short",
                day: "numeric",
              }),
            }),
          )
        : expired
          ? resolve(
              msg("Your last confirmed access period has ended. Refresh to check your status."),
            )
          : null,
    features: active
      ? [
          status.features.managedConnect ? resolve(msg("Managed Connect")) : null,
          status.features.pushNotifications ? resolve(msg("Push notifications")) : null,
          status.features.liveActivities ? resolve(msg("Live Activities")) : null,
        ]
          .filter(Boolean)
          .join(" · ") || resolve(msg("Managed features are not enabled for this account yet."))
      : null,
  };
}
