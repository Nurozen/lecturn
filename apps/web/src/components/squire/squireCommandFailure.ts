import { thrownErrorMessage } from "@lecturn/client-runtime/errors";
import { squashAtomCommandFailure } from "@lecturn/client-runtime/state/runtime";

import type { MessageResolver } from "../../i18n/messages";

export function commandFailureMessage(
  result: Parameters<typeof squashAtomCommandFailure>[0],
  fallback: string,
  resolve: MessageResolver,
) {
  const message = thrownErrorMessage(squashAtomCommandFailure(result), resolve);
  return message !== null && message.trim() !== "" ? message : fallback;
}
