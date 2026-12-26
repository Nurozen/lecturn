import { AppsError } from "@lecturn/contracts";

/** A message as the app may read it; the whole one ends with what failed on the host. */
const messagesForApps = new WeakMap<object, string>();

export const unavailable = (message: string) => (cause: unknown) => {
  const reason = cause instanceof Error ? cause.message : String(cause);
  const error = new AppsError({ code: "unavailable", message: `${message}: ${reason}` });
  messagesForApps.set(error, `${message}.`);
  return error;
};

export const messageForApps = (error: object): string | undefined => messagesForApps.get(error);
