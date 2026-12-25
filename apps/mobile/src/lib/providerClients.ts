import { getProviderClient, openRouterIcon } from "@lecturn/client-runtime/provider-clients";
import { SCRIPTED_PROVIDER_EMBLEM } from "@lecturn/shared/providerEmblems";

type ProviderIcon = NonNullable<NonNullable<ReturnType<typeof getProviderClient>>["icon"]>;

/**
 * The scripted driver runs only under LECTURN_TEST_PROVIDERS, and OpenRouter is a cloud
 * dictation vendor, so both have an icon here but no registry entry.
 */
export function getProviderIcon(driver: string | null | undefined): ProviderIcon | undefined {
  if (driver === "scripted") return SCRIPTED_PROVIDER_EMBLEM;
  if (driver === "openrouter") return openRouterIcon;
  return getProviderClient(driver)?.icon;
}
