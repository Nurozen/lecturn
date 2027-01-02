import { NEW_REQUEST_GUARD_MS } from "@lecturn/client-runtime/state/thread-requests";
import { useLayoutEffect, useRef } from "react";

/**
 * Drops a press in the first half second after the caller is shown, or is shown in another
 * `place`: it was meant for what stood there before.
 */
export function useNewRequestGuard(place?: string | boolean) {
  const shownAt = useRef(0);
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- stamps the commit that put the request on screen, which a press is timed against
  useLayoutEffect(() => {
    shownAt.current = performance.now();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the new place is the trigger
  }, [place]);
  return (action: () => unknown) => {
    if (performance.now() - shownAt.current >= NEW_REQUEST_GUARD_MS) void action();
  };
}
