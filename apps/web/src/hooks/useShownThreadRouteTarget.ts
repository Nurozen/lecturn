import { scopedThreadKey } from "@lecturn/client-runtime/environment";
import { useMatches, type AnyRouteMatch } from "@tanstack/react-router";
import { useState } from "react";

import {
  getAppModalReturnMatches,
  getAppModalReturnThreadTarget,
  isAppModalPage,
} from "../components/sidebar/mainAppLocation";
import type { ThreadRouteTarget } from "../threadRoutes";
import { useThreadRouteTarget } from "./useThreadRouteTarget";

function threadRouteTargetKey(target: ThreadRouteTarget | null) {
  if (!target) return null;
  return target.kind === "server" ? scopedThreadKey(target.threadRef) : target.draftId;
}

const matchesAppModal = (matches: ReadonlyArray<AnyRouteMatch>) =>
  matches.some((match) => isAppModalPage(match.pathname));

/** Settings and Usage render over the thread that opened them; that thread stays the shown one. */
export function useShownThreadRouteTarget() {
  const routeTarget = useThreadRouteTarget();
  // Read matches, not location, so this agrees with the params useThreadRouteTarget reads.
  const modalOpen = useMatches({ select: matchesAppModal });
  const [backgroundTarget, setBackgroundTarget] = useState(() =>
    modalOpen ? getAppModalReturnThreadTarget() : routeTarget,
  );
  if (!modalOpen && threadRouteTargetKey(backgroundTarget) !== threadRouteTargetKey(routeTarget)) {
    setBackgroundTarget(routeTarget);
  }
  return { shownTarget: modalOpen ? backgroundTarget : routeTarget, modalOpen };
}

/** The same for a page that is no thread, such as a Squire: `keyOf` its match, or null elsewhere. */
export function useShownRouteKey(routeId: string, keyOf: (match: AnyRouteMatch) => string) {
  const readKey = (matches: ReadonlyArray<AnyRouteMatch>) => {
    const match = matches.find((candidate) => candidate.routeId === routeId);
    return match === undefined ? null : keyOf(match);
  };
  const routeKey = useMatches({ select: readKey });
  const modalOpen = useMatches({ select: matchesAppModal });
  const [backgroundKey, setBackgroundKey] = useState(() =>
    modalOpen ? readKey(getAppModalReturnMatches()) : routeKey,
  );
  if (!modalOpen && backgroundKey !== routeKey) setBackgroundKey(routeKey);
  return modalOpen ? backgroundKey : routeKey;
}
