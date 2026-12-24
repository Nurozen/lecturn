import type { EnvironmentId } from "@lecturn/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "~/rpc/atomRegistry";

// Apart from the dialog, which imports Clerk: phone hosts run the palette without it.
export const mcpWizardRequestAtom = Atom.make<{
  readonly environmentId: EnvironmentId | null;
} | null>(null).pipe(Atom.keepAlive, Atom.withLabel("mcp:use-in-another-app"));

/** Opens the wizard for `environmentId`, or for the one Sharing & access picks when null. */
export function openUseInAnotherApp(environmentId: EnvironmentId | null): void {
  appAtomRegistry.set(mcpWizardRequestAtom, { environmentId });
}

export function closeUseInAnotherApp(): void {
  appAtomRegistry.set(mcpWizardRequestAtom, null);
}
