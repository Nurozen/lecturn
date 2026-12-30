import { msg } from "gt-react-native";

/** Marked text of the release stage badge; resolve it before display. */
export function resolveMobileStageLabel(appVariant: unknown): string | null {
  if (appVariant === "development") return msg("Dev", { $context: "app release stage badge" });
  if (appVariant === "preview") return msg("Nightly", { $context: "app release stage badge" });
  return null;
}
