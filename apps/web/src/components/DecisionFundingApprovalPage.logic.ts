import { msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import type { ExtensionFeatureId, RelayDecisionsStatus } from "@lecturn/contracts";

/** Marked with `msg()`; resolve before showing. */
export const EXTENSION_FEATURE_LABELS: Record<ExtensionFeatureId, string> = {
  decisions: msg("Decisions"),
  contextual: msg("Contextual"),
  squires: msg("Room routing with Jev"),
};

export function decisionFundingDenial(
  reason: RelayDecisionsStatus["reason"] | undefined,
  featureName: string,
  resolve: MessageResolver,
) {
  switch (reason) {
    case "disabled":
      return {
        message: resolve(
          msg(
            "{featureName} is currently disabled for this service. Membership changes will not enable it.",
            { featureName },
          ),
        ),
        manageMembership: false,
      };
    case "cohort":
      return {
        message: resolve(
          msg("{featureName} is not enabled for this account during the current rollout.", {
            featureName,
          }),
        ),
        manageMembership: false,
      };
    case "stale-billing":
      return {
        message: resolve(
          msg(
            "We could not verify your current billing status. Reload this request to check again.",
          ),
        ),
        manageMembership: false,
      };
    case "trial":
      return {
        message: resolve(
          msg(
            "{featureName} requires an eligible paid membership and is not available during a trial.",
            { featureName },
          ),
        ),
        manageMembership: true,
      };
    case "not-paid":
      return {
        message: resolve(
          msg("This account does not have an eligible paid membership for {featureName}.", {
            featureName,
          }),
        ),
        manageMembership: true,
      };
    default:
      return {
        message: resolve(
          msg(
            "{featureName} access could not be confirmed for this request. Reload this request to try again.",
            { featureName },
          ),
        ),
        manageMembership: false,
      };
  }
}
