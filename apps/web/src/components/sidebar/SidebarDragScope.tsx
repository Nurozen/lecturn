import { useGT } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import {
  DndContext,
  useSensor,
  useSensors,
  type AutoScrollOptions,
  type CollisionDetection,
  type DragEndEvent,
  type Modifier,
} from "@dnd-kit/core";
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, useSortable, type SortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  parseScopedThreadKey,
  scopeThreadRef,
  scopedThreadKey,
} from "@lecturn/client-runtime/environment";
import type { EnvironmentThreadShell } from "@lecturn/client-runtime/state/models";
import { activeThreadSortKey, sortSettledThreads } from "@lecturn/client-runtime/state/thread-sort";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@lecturn/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@lecturn/contracts";
import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { useStableCallback } from "../../hooks/useStableCallback";
import type { useThreadActions } from "../../hooks/useThreadActions";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { environmentServerConfigsAtom } from "../../state/server";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentsWithScope,
} from "../../state/session";
import { cn } from "../../lib/utils";
import { accountByEnvironmentIdAtom } from "../../cloud/connectAccounts";
import { knownConnectAccountsAtom } from "../../cloud/knownAccounts";
import {
  animateSidebarLayoutChanges,
  applySidebarThreadDrop,
  planSidebarThreadDrop,
  resolveSidebarDropTarget,
  resolveSidebarDropVerb,
  sidebarListItemId,
  sidebarMarkerId,
  type SidebarListMarker,
  type SidebarSection,
  type SidebarThreadDropPlan,
  type SidebarDropVerb,
} from "../Sidebar.logic";
import {
  createSidebarCollisionDetection,
  createSidebarSortingStrategy,
  limitSidebarCollisionToScope,
  restrictBelowSidebarLabel,
} from "../Sidebar.drag";
import { SidebarPointerSensor } from "../Sidebar.pointer";
import { createSidebarListMotion } from "../Sidebar.motion";
import { createSidebarShiftGuard } from "../Sidebar.shiftGuard";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { useThreadSelectionStore } from "../../threadSelectionStore";
import {
  dropThreadContext,
  endThreadContextDrag,
  moveThreadContextDrag as moveThreadContextDragGhost,
} from "../chat/threadContextDrag";
import {
  buildScopedSidebarItems,
  projectSidebarDrop,
  sidebarDropConfirmed,
  type SidebarDropHold,
  type SidebarLists,
} from "./sidebarDragScope.logic";

export type SortableThreadRowBag = Pick<
  ReturnType<typeof useSortable>,
  "listeners" | "setNodeRef" | "transform" | "transition" | "isDragging"
>;
// dnd-kit's 20% edge zone at full speed runs the list away while the pointer rests near the bottom.
const SIDEBAR_AUTO_SCROLL: AutoScrollOptions = { threshold: { x: 0, y: 0.05 }, acceleration: 3 };

const keyOf = (thread: EnvironmentThreadShell) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
interface SidebarDragContext {
  enabledKeys: ReadonlySet<string>;
  draggableKeys: ReadonlySet<string>;
  from: SidebarSection | null;
  destination: SidebarSection | null;
  suspend: (controller: ReturnType<typeof createSidebarListMotion>, add: boolean) => void;
  dragging: boolean;
  baselineKey: string;
  activeCount: number;
  settledCount: number;
  registerNode: (id: string, node: HTMLElement | null) => void;
  /** The lifted row left the list sideways: it now carries thread context
      to a composer instead of reordering. */
  contextDrag: boolean;
}
const DragScope = createContext<SidebarDragContext | null>(null);

function SidebarDragProvider(props: SidebarDragContext & { children: ReactNode }) {
  const {
    enabledKeys,
    draggableKeys,
    from,
    destination,
    suspend,
    dragging,
    baselineKey,
    activeCount,
    settledCount,
    registerNode,
    contextDrag,
  } = props;
  const value = {
    enabledKeys,
    draggableKeys,
    from,
    destination,
    suspend,
    dragging,
    baselineKey,
    activeCount,
    settledCount,
    registerNode,
    contextDrag,
  };
  return <DragScope value={value}>{props.children}</DragScope>;
}

function useSidebarDropHold(lists: SidebarLists, enabled: boolean) {
  const [hold, setHold] = useState<SidebarDropHold | null>(null);
  if (hold && (!enabled || sidebarDropConfirmed(lists, hold))) setHold(null);
  return [hold, setHold] as const;
}

/** Each account list, or each project in the hierarchy, owns a DndContext.
 * Structural IDs, measured order, optimistic acknowledgement and writes never
 * escape that list. Hidden keys remain reservations in the planner. */
export function SidebarDragScope(props: {
  reservedKeys: {
    readonly pinned: ReadonlyMap<string, string | null>;
    readonly active: ReadonlyMap<string, string | null>;
  };
  actions: ReturnType<typeof useThreadActions>;
  lists: SidebarLists;
  enabled: boolean;
  /** Project folders own their order, so rows only drag out to a composer as context. */
  contextOnly?: boolean;
  /** Working beta shelf; its rows are neither drag sources nor destinations. */
  workingExpanded?: boolean;
  /** Working beta: the inbox is time-ordered, so drops there only change lifecycle. */
  sortInbox?: (threads: readonly EnvironmentThreadShell[]) => EnvironmentThreadShell[];
  snoozedExpanded: boolean;
  settledExpanded: boolean;
  settledLimit: number;
  retainCurrentSettled?: boolean;
  routeThreadKey: string | null;
  onSettle: (ref: ScopedThreadRef) => Promise<AtomCommandResult<unknown, unknown> | null>;
  children: (lists: SidebarLists) => ReactNode;
}) {
  const gt = useGT();
  const configs = useAtomValue(environmentServerConfigsAtom);
  const accounts = useAtomValue(accountByEnvironmentIdAtom);
  const known = useAtomValue(knownConnectAccountsAtom);
  // Subscribe to operate grants so rows become movable once a connection's session loads.
  const environmentKey = [
    ...new Set(
      Object.values(props.lists)
        .flat()
        .map((thread) => thread.environmentId),
    ),
  ]
    .toSorted()
    .join("\n");
  const environments =
    environmentKey === ""
      ? []
      : environmentKey.split("\n").map((id) => ({ environmentId: id as EnvironmentId }));
  const operable = useEnvironmentsWithScope(environments, AuthOrchestrationOperateScope);
  const connected = new Set(useConnectedEnvironmentIds());
  // A drop writes every reassigned row, so a row is only movable when its account is signed in,
  // its environment is connected (configs stay cached offline) and its connection may change
  // threads. Checked again before each write.
  const canAccess = (thread: EnvironmentThreadShell) => {
    const account = accounts.get(thread.environmentId);
    return (
      connected.has(thread.environmentId) &&
      (!account || !known.needsSignIn.includes(account)) &&
      operable.has(thread.environmentId) &&
      readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope)
    );
  };
  const { actions } = props;
  const [hold, setHold] = useSidebarDropHold(props.lists, props.enabled);
  const [drag, setDrag] = useState<{
    key: string;
    section: SidebarSection;
    occurredAt: string;
    activationY: number | null;
    geometry: Pick<
      Parameters<typeof createSidebarSortingStrategy>[0],
      "scale" | "gap" | "slimHeight" | "boundaryLabelHeight"
    >;
  } | null>(null);
  const [destination, setDestination] = useState<SidebarSection | null>(null);
  const [contextDrag, setContextDrag] = useState(false);
  // Horizontal extent of the picked-up row: leaving it sideways turns the
  // gesture into a thread-context drag toward a composer.
  const contextDragRef = useRef<{ key: string; left: number; right: number } | null>(null);
  const dragScrollRef = useRef<{ readonly viewport: Element; readonly top: number } | null>(null);
  const controllers = useRef(new Set<ReturnType<typeof createSidebarListMotion>>());
  const sortableNodes = useRef(new Map<string, HTMLElement>());
  const reservation = useRef<{
    release: () => void;
    bounds: () => Pick<DOMRect, "top" | "bottom" | "left" | "right">;
  } | null>(null);
  // Stable: a new identity gives every row a new ref, which re-renders and re-attaches them all.
  const registerNode = useStableCallback((id: string, node: HTMLElement | null) => {
    if (node) sortableNodes.current.set(id, node);
    else sortableNodes.current.delete(id);
  });
  const scopeBounds = () => reservation.current?.bounds() ?? null;
  const sensorRef = useRef<SidebarPointerSensor | null>(null);
  const labelTopRef = useRef<number | null>(null);
  const labelOffsetRef = useRef<number | null>(null);
  const restrictBelowPins: Modifier = (args) => {
    if (labelOffsetRef.current === null && args.containerNodeRect && labelTopRef.current !== null)
      labelOffsetRef.current = labelTopRef.current - args.containerNodeRect.top;
    return restrictBelowSidebarLabel(args, labelOffsetRef.current ?? 0);
  };
  const suspend = () => {
    for (const controller of controllers.current) controller.suspend();
  };
  const finishDrag = (started: boolean) => {
    sensorRef.current = null;
    contextDragRef.current = null;
    dragScrollRef.current = null;
    endThreadContextDrag();
    setContextDrag(false);
    if (!started) return;
    for (const controller of controllers.current) controller.release();
    reservation.current?.release();
    reservation.current = null;
    setDrag(null);
    setDestination(null);
  };
  const attachSensor = (sensor: SidebarPointerSensor) => {
    sensorRef.current = sensor;
  };
  const cancelDrag = () => sensorRef.current?.cancel();
  // Search unmounts this scope while the Sidebar stays; its rows are gone, so a drag can never drop.
  const cancelDragOnUnmount = useEffectEvent(cancelDrag);
  const mounted = useRef(true);
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- tracks mount for the drop's async pin writes and cancels an in-flight drag when search unmounts the scope
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      cancelDragOnUnmount();
    };
  }, []);
  const canonical = new Map(
    Object.values(props.lists)
      .flat()
      .map((thread) => [keyOf(thread), thread]),
  );
  const live = useRef({ props, configs, canAccess, canonical });
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- publishes the committed props to a ref that drag handlers and the drop's async pin writes read
  useLayoutEffect(() => {
    live.current = { props, configs, canAccess, canonical };
  });
  const { sortInbox } = props;
  const lists = projectSidebarDrop(props.lists, hold, sortInbox);
  const items = buildScopedSidebarItems(lists, {
    workingExpanded: props.workingExpanded === true,
    snoozedExpanded: props.snoozedExpanded,
    settledExpanded: props.settledExpanded,
    settledLimit: props.settledLimit,
    routeThreadKey: props.routeThreadKey,
    ...(props.retainCurrentSettled === undefined
      ? {}
      : { retainCurrentSettled: props.retainCurrentSettled }),
  });
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- cancels the drag sensor's gesture once its row leaves the list or the scope is disabled
  useEffect(() => {
    if (
      drag &&
      (!props.enabled || !items.some((item) => item.kind === "thread" && item.key === drag.key))
    )
      cancelDrag();
  }, [cancelDrag, drag, items, props.enabled]);
  const draggableKeys = new Set(
    [...canonical.values()]
      .filter((thread) => {
        const c = configs.get(thread.environmentId)?.environment.capabilities;
        return canAccess(thread) && c?.threadPinning === true && c.threadPinReorder === true;
      })
      .map(keyOf),
  );
  const activeReorderableKeys = new Set(
    [...canonical.values()]
      .filter(
        (thread) =>
          draggableKeys.has(keyOf(thread)) &&
          configs.get(thread.environmentId)?.environment.capabilities.threadActiveReorder === true,
      )
      .map(keyOf),
  );
  const pinnedKeysById = props.reservedKeys.pinned;
  // A row nobody arranged sorts by its implied key, so a drop beside it writes the moved row only.
  const activeKeysById = new Map([
    ...props.reservedKeys.active,
    ...lists.active.map((thread) => [keyOf(thread), activeThreadSortKey(thread)] as const),
  ]);
  const sectionOf = (key: string) =>
    (Object.keys(props.lists) as SidebarSection[]).find((section) =>
      props.lists[section]?.some((thread) => keyOf(thread) === key),
    );
  const planFor = (activeKey: string, overId: string): SidebarThreadDropPlan => {
    const source = canonical.get(activeKey);
    const section = sectionOf(activeKey);
    const target = resolveSidebarDropTarget(items, activeKey, overId);
    if (
      !props.enabled ||
      !source ||
      source.archivedAt !== null ||
      !section ||
      !target ||
      !draggableKeys.has(activeKey)
    )
      return { kind: "none" };
    return planSidebarThreadDrop({
      activeKey,
      activeSection: section,
      activePinned: source.pinnedAt != null,
      activeSettled: source.settledOverride === "settled",
      supportsSettlement:
        configs.get(source.environmentId)?.environment.capabilities.threadSettlement === true,
      target,
      pinnedOrder: lists.pinned.map(keyOf),
      activeOrder: lists.active.map(keyOf),
      pinnedKeysById,
      activeKeysById,
      reorderableKeys: draggableKeys,
      activeReorderableKeys,
      activeTimeOrdered: sortInbox !== undefined,
    });
  };
  const contextDragThreads = () => contextDragThreadRefs(contextDragRef.current?.key ?? null);
  const pointerOutsideList = (point: { x: number; y: number }) => {
    const bounds = contextDragRef.current;
    return bounds !== null && (point.x < bounds.left || point.x > bounds.right);
  };
  // The path out of the list often crosses dnd-kit's edge zone, which autoscrolls the sidebar.
  const restoreDragScroll = () => {
    const scroll = dragScrollRef.current;
    if (scroll && scroll.viewport.scrollTop !== scroll.top) scroll.viewport.scrollTop = scroll.top;
  };
  const moveContextDrag = (point: { x: number; y: number }) => {
    const outside = pointerOutsideList(point);
    setContextDrag(outside);
    if (!outside) {
      endThreadContextDrag();
      return false;
    }
    restoreDragScroll();
    const threads = contextDragThreads();
    const title =
      live.current.canonical.get(contextDragRef.current?.key ?? "")?.title.trim() || gt("Thread");
    moveThreadContextDragGhost(point, { title, count: threads.length });
    return true;
  };
  const dropContextDrag = (point: { x: number; y: number }) => {
    if (!pointerOutsideList(point)) return false;
    restoreDragScroll();
    dropThreadContext(point, contextDragThreads());
    // Releasing outside the list never reorders, whether or not a composer took the drop.
    return true;
  };
  const sensors = useSensors(
    useSensor(SidebarPointerSensor, {
      distance: 6,
      onAttach: attachSensor,
      onFinish: finishDrag,
      onMove: moveContextDrag,
      onDrop: dropContextDrag,
    }),
  );
  const contextOnly = props.contextOnly === true;
  const strategyInput = {
    items,
    enabled: !contextDrag && !contextOnly,
    ...drag?.geometry,
    settledOrder: sortSettledThreads(
      drag && canonical.has(drag.key)
        ? [
            ...lists.settled.filter((thread) => keyOf(thread) !== drag.key),
            applySidebarThreadDrop(canonical.get(drag.key)!, "settled", drag.occurredAt),
          ]
        : lists.settled,
    ).map(keyOf),
    // Working beta: the inbox is time-ordered too, so the preview shows the
    // slot a drop will land in, not the slot under the pointer.
    ...(sortInbox && drag && canonical.has(drag.key)
      ? {
          activeOrder: sortInbox([
            ...lists.active.filter((thread) => keyOf(thread) !== drag.key),
            applySidebarThreadDrop(canonical.get(drag.key)!, "active", drag.occurredAt),
          ]).map(keyOf),
        }
      : {}),
    settledExpanded: props.settledExpanded,
    settledVisibleCount: props.settledLimit,
    snoozedThreadCount: lists.snoozed.length,
    routeThreadKey:
      props.retainCurrentSettled === false && !props.settledExpanded ? null : props.routeThreadKey,
  };
  const strategy = createSidebarSortingStrategy(strategyInput);
  const end = (event: DragEndEvent) => {
    if (contextOnly || hold || !event.over) return;
    const activeKey = String(event.active.id);
    const overId = String(event.over.id);
    const source = canonical.get(activeKey);
    const section = sectionOf(activeKey);
    const target = resolveSidebarDropTarget(items, activeKey, overId);
    const plan = planFor(activeKey, overId);
    if (!source || !section || !target || plan.kind === "none") return;
    const assignments =
      plan.kind === "pin"
        ? [
            ...(plan.orderKey === undefined ? [] : [{ id: activeKey, orderKey: plan.orderKey }]),
            ...plan.extraAssignments,
          ]
        : plan.kind === "settle"
          ? []
          : plan.assignments;
    const drop: SidebarDropHold = {
      key: activeKey,
      sourceSection: section,
      section: target.section,
      occurredAt: new Date().toISOString(),
      clearsSnooze: plan.kind !== "reorder-pinned",
      order: plan.kind === "settle" ? null : plan.order,
      // Stored keys, not sort keys: a row gaining its implied key is not a foreign write.
      keysAtDrop: target.section === "active" ? props.reservedKeys.active : pinnedKeysById,
      assignedKeys: new Map(assignments.map(({ id, orderKey }) => [id, orderKey])),
    };
    setHold(drop);
    void (async () => {
      const release = () => setHold((current) => (current === drop ? null : current));
      // Revalidate scope membership and capability before each asynchronous write.
      const stillOwned = (key: string, activeOrder = false) => {
        const state = live.current;
        const thread = Object.values(state.props.lists)
          .flat()
          .find((candidate) => keyOf(candidate) === key);
        const capability =
          thread && state.configs.get(thread.environmentId)?.environment.capabilities;
        return (
          mounted.current &&
          state.props.enabled &&
          thread != null &&
          state.canAccess(thread) &&
          thread.archivedAt === null &&
          capability?.threadPinning === true &&
          capability.threadPinReorder === true &&
          (!activeOrder || capability.threadActiveReorder === true)
        );
      };
      const run = async (operation: () => Promise<AtomCommandResult<unknown, unknown> | null>) => {
        // A time-ordered inbox (Working beta) places nothing, so it needs no active ordering.
        if (!stillOwned(activeKey, plan.kind === "move-active" && plan.order !== null)) {
          release();
          return false;
        }
        const result = await operation();
        if (result?._tag === "Success") return true;
        release();
        if (result && !isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt("Failed to move thread"),
              description: error instanceof Error ? error.message : gt("An error occurred."),
            }),
          );
        }
        return false;
      };
      const ref = scopeThreadRef(source.environmentId, source.id);
      if (plan.kind === "settle") {
        await run(() => props.onSettle(ref));
        return;
      }
      if (
        plan.kind === "pin" &&
        !(await run(() =>
          actions.pinThread(ref, plan.orderKey === undefined ? {} : { orderKey: plan.orderKey }),
        ))
      )
        return;
      if (plan.kind === "move-active") {
        if (plan.unpin && !(await run(() => actions.unpinThread(ref)))) return;
        if (plan.unsettle && !(await run(() => actions.unsettleThread(ref)))) return;
        if (plan.unsnooze && !(await run(() => actions.unsnoozeThread(ref)))) return;
      }
      const writes = plan.kind === "pin" ? plan.extraAssignments : plan.assignments;
      for (const assignment of writes) {
        const thread = canonical.get(assignment.id);
        if (!thread || !stillOwned(assignment.id, plan.kind === "move-active")) {
          release();
          return;
        }
        if (
          !(await run(() =>
            (plan.kind === "move-active"
              ? actions.reorderActiveThread
              : actions.reorderPinnedThread)(
              scopeThreadRef(thread.environmentId, thread.id),
              assignment.orderKey,
            ),
          ))
        )
          return;
      }
    })();
  };
  const detectCollision = createSidebarCollisionDetection(
    (id) => !!drag && planFor(drag.key, id).kind !== "none",
    {
      items,
      activationY: drag?.activationY ?? null,
    },
  );
  const collisionDetection: CollisionDetection = (args) =>
    limitSidebarCollisionToScope(detectCollision, scopeBounds)(args);
  const registerMotion = (controller: ReturnType<typeof createSidebarListMotion>, add: boolean) => {
    if (add) controllers.current.add(controller);
    else controllers.current.delete(controller);
  };
  const baselineKey = `${props.enabled}:${props.workingExpanded === true}:${props.snoozedExpanded}:${props.settledExpanded}:${props.settledLimit}:${props.routeThreadKey}`;
  const from = contextDrag ? null : (drag?.section ?? null);
  const dragging = drag !== null;
  const itemIds = items.map(sidebarListItemId);
  const enabledIds = props.enabled ? itemIds : [];
  const draggableIds = hold ? [] : [...draggableKeys];

  return (
    <DndContext
      sensors={sensors}
      autoScroll={contextDrag || contextOnly ? false : SIDEBAR_AUTO_SCROLL}
      modifiers={[restrictToVerticalAxis, restrictBelowPins, restrictToFirstScrollableAncestor]}
      collisionDetection={collisionDetection}
      onDragStart={(event) => {
        const key = String(event.active.id);
        const rowNode = sortableNodes.current.get(key);
        const rowRect = rowNode?.getBoundingClientRect();
        contextDragRef.current = rowRect ? { key, left: rowRect.left, right: rowRect.right } : null;
        const viewport = rowNode?.closest('[data-slot="scroll-area-viewport"]');
        dragScrollRef.current = viewport ? { viewport, top: viewport.scrollTop } : null;
        const section = sectionOf(key);
        if (
          contextOnly ||
          !props.enabled ||
          hold ||
          !section ||
          section === "working" ||
          !draggableKeys.has(key)
        )
          return;
        const occurredAt = new Date().toISOString();
        suspend();
        labelTopRef.current = null;
        labelOffsetRef.current = null;
        const header = sortableNodes.current.get(sidebarMarkerId("pinned-header"));
        const tail = sortableNodes.current.get(sidebarMarkerId("settled-placeholder"));
        let root = header?.parentElement;
        if (tail) while (root && !root.contains(tail)) root = root.parentElement;
        const geometry: NonNullable<typeof drag>["geometry"] = {};
        if (root && header && tail) {
          const rootRect = root.getBoundingClientRect();
          const scale = root.offsetWidth > 0 ? rootRect.width / root.offsetWidth : 1;
          const label = header.querySelector<HTMLElement>("[data-sidebar-drag-label]");
          const hint = tail.querySelector<HTMLElement>("[data-sidebar-drag-placeholder]");
          const labelRect = label?.getBoundingClientRect();
          // The label's top inset also supplies its bottom clearance.
          const labelHeight = labelRect
            ? labelRect.height + 2 * (labelRect.top - header.getBoundingClientRect().top)
            : 0;
          geometry.scale = scale;
          geometry.gap =
            (Number.parseFloat(getComputedStyle(header.parentElement!).rowGap) || 0) * scale;
          geometry.boundaryLabelHeight = labelHeight / scale;
          if (hint) geometry.slimHeight = hint.getBoundingClientRect().height;
          labelTopRef.current = header.getBoundingClientRect().top + labelHeight;
          // In the hierarchy, the last shelf owns the padding; padding the
          // shared project list would put it after child projects instead.
          let end: HTMLElement = tail;
          while (end.parentElement && end.parentElement !== root) end = end.parentElement;
          const paddingNode = tail.parentElement === root ? root : end;
          const rects = items.map((item) =>
            sortableNodes.current.get(sidebarListItemId(item))?.getBoundingClientRect(),
          );
          const activeIndex = items.findIndex((item) => sidebarListItemId(item) === key);
          const bottom = (paddingNode === root ? rootRect : end.getBoundingClientRect()).bottom;
          const overflow = createSidebarSortingStrategy({
            ...strategyInput,
            ...geometry,
            settledOrder: sortSettledThreads([
              ...lists.settled.filter((thread) => keyOf(thread) !== key),
              applySidebarThreadDrop(canonical.get(key)!, "settled", occurredAt),
            ]).map(keyOf),
          }).measureOverflow(rects, activeIndex, bottom);
          const padding = paddingNode.style.paddingBottom;
          const restingPadding =
            Number.parseFloat(getComputedStyle(paddingNode).paddingBottom) || 0;
          paddingNode.style.paddingBottom = `${restingPadding + overflow / scale}px`;
          const scopeRoot = root;
          reservation.current = {
            release: () => {
              paddingNode.style.paddingBottom = padding;
            },
            bounds: () => {
              const rect = scopeRoot.getBoundingClientRect();
              return {
                left: rect.left,
                right: rect.right,
                top: rect.top,
                bottom:
                  paddingNode === scopeRoot ? rect.bottom : end.getBoundingClientRect().bottom,
              };
            },
          };
        }
        setDrag({
          key,
          section,
          occurredAt,
          activationY:
            event.activatorEvent instanceof PointerEvent ? event.activatorEvent.clientY : null,
          geometry,
        });
        setDestination(section);
      }}
      onDragOver={(event) =>
        setDestination(
          contextDrag || contextOnly
            ? null
            : event.over && planFor(String(event.active.id), String(event.over.id)).kind !== "none"
              ? (resolveSidebarDropTarget(items, String(event.active.id), String(event.over.id))
                  ?.section ?? null)
              : null,
        )
      }
      onDragEnd={end}
    >
      <StableSortableContext itemKey={itemIds.join("\n")} strategy={strategy}>
        <SidebarDragProvider
          enabledKeys={new Set(enabledIds)}
          draggableKeys={new Set(draggableIds)}
          from={from}
          destination={destination}
          suspend={registerMotion}
          dragging={dragging}
          baselineKey={baselineKey}
          activeCount={lists.active.length}
          settledCount={
            items.filter((item) => item.kind === "thread" && item.section === "settled").length
          }
          registerNode={registerNode}
          contextDrag={contextDrag || contextOnly}
        >
          {props.children(lists)}
        </SidebarDragProvider>
      </StableSortableContext>
    </DndContext>
  );
}

// Opening another thread rebuilds an equal list. dnd-kit compares the array by identity and gives
// every row a new transition when it changes, so derive it from its content.
function StableSortableContext(props: {
  itemKey: string;
  strategy: SortingStrategy;
  children: ReactNode;
}) {
  return (
    <SortableContext items={props.itemKey.split("\n")} strategy={props.strategy}>
      {props.children}
    </SortableContext>
  );
}

// A hook of its own so the compiler can memoize the bag: read inline, the drag scope makes it new on
// every render, which re-renders every memoized row.
function useSortableRowBag(
  key: string,
  dragDisabled: boolean,
  dropDisabled: boolean,
  contextDrag: boolean,
  registerNode: SidebarDragContext["registerNode"] | undefined,
): SortableThreadRowBag {
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: key,
    disabled: { draggable: dragDisabled, droppable: dropDisabled },
    animateLayoutChanges: animateSidebarLayoutChanges,
  });
  const attach = (node: HTMLElement | null) => {
    setNodeRef(node);
    registerNode?.(key, node);
  };
  return {
    listeners,
    setNodeRef: attach,
    transform: contextDrag ? null : transform,
    // The lifted row normally follows the pointer without a transition.
    // When it becomes a context ghost, glide its sidebar copy back home.
    transition: contextDrag && isDragging ? "transform 150ms ease-out" : transition,
    isDragging: isDragging && !contextDrag,
  };
}

export function ScopedSortableThreadRow(props: {
  thread: EnvironmentThreadShell;
  /** A row being renamed keeps pointer gestures for text selection. */
  dragDisabled?: boolean;
  children: (
    bag: SortableThreadRowBag | undefined,
    verb: SidebarDropVerb | null,
    overPinned: boolean,
  ) => ReactNode;
}) {
  const scope = useContext(DragScope);
  const key = keyOf(props.thread);
  // Subscribes the row to its grant so a scope change re-enables or blocks pickup immediately.
  const canOperateThread = useEnvironmentScope(
    props.thread.environmentId,
    AuthOrchestrationOperateScope,
  );
  const dropDisabled = !scope?.enabledKeys.has(key);
  const bag = useSortableRowBag(
    key,
    props.dragDisabled === true ||
      !canOperateThread ||
      dropDisabled ||
      !scope?.draggableKeys.has(key),
    dropDisabled,
    scope?.contextDrag === true,
    scope?.registerNode,
  );
  return props.children(
    scope ? bag : undefined,
    scope?.from ? resolveSidebarDropVerb(scope.from, scope.destination) : null,
    scope?.destination === "pinned",
  );
}

export function SidebarDragBoundary(props: {
  marker: SidebarListMarker;
  label: string;
  children?: ReactNode;
  className?: string;
  "data-thread-selection-safe"?: boolean;
}) {
  const scope = useContext(DragScope);
  const id = sidebarMarkerId(props.marker);
  const { setNodeRef, transform, transition } = useSortable({
    id,
    disabled: { draggable: true, droppable: !scope?.enabledKeys.has(id) },
    animateLayoutChanges: animateSidebarLayoutChanges,
  });
  const registerNode = scope?.registerNode;
  const attach = (node: HTMLElement | null) => {
    setNodeRef(node);
    registerNode?.(id, node);
  };
  const section =
    props.marker === "pinned-header"
      ? "pinned"
      : props.marker.startsWith("settled")
        ? "settled"
        : props.marker === "snoozed-header"
          ? "snoozed"
          : props.marker === "working-header"
            ? "working"
            : "active";
  const boundary = props.marker === "pinned-header" || props.marker === "pinned-divider";
  const placeholder = props.marker.endsWith("-placeholder");
  const visible = scope?.dragging === true;
  const isDropTarget = visible && scope?.destination === section;
  const count = section === "active" ? scope?.activeCount : scope?.settledCount;
  const showHint =
    visible &&
    (count === 0 ||
      (count === 1 &&
        scope?.from === section &&
        scope.destination !== null &&
        scope.destination !== section));
  return (
    <li
      ref={attach}
      data-thread-selection-safe
      data-testid={`sidebar-${props.marker}`}
      style={{
        transform: CSS.Translate.toString(transform),
        transition: placeholder ? "none" : transition,
        visibility: transform?.scaleY === 0 ? "hidden" : undefined,
      }}
      className={cn(
        "relative list-none",
        boundary || placeholder ? "-mb-px h-0" : props.children ? "" : "h-8",
        visible &&
          props.marker === "settled-header" &&
          "[&_button]:text-sidebar-foreground/80 [&_span]:text-sidebar-foreground/80",
        isDropTarget && "[&_button]:text-primary [&_span]:text-primary [&_.h-px]:bg-primary/50",
        props.className,
      )}
    >
      {props.children ??
        (placeholder ? (
          <div
            aria-hidden={!showHint}
            data-sidebar-drag-placeholder=""
            style={{ visibility: showHint ? undefined : "hidden" }}
            className={cn(
              "absolute inset-x-0 top-0 flex h-9 items-center justify-center rounded-md border border-dashed border-sidebar-foreground/25 text-xs text-sidebar-foreground/80",
              isDropTarget && "border-primary/40 bg-primary/5 text-primary",
            )}
          >
            {props.label}
          </div>
        ) : boundary ? (
          <div
            data-sidebar-drag-label
            aria-hidden={!visible}
            style={{ visibility: visible ? undefined : "hidden" }}
            className={cn(
              "pointer-events-none absolute inset-x-2 top-1 flex h-4 items-center gap-2",
              visible && "sidebar-drag-boundary-label",
            )}
          >
            <span
              className={cn(
                "shrink-0 text-xs font-medium",
                isDropTarget ? "text-primary" : "text-sidebar-foreground/80",
              )}
            >
              {props.label}
            </span>
            <span
              aria-hidden
              className={cn(
                "h-px flex-1",
                isDropTarget ? "bg-primary/50" : "bg-sidebar-foreground/25",
              )}
            />
          </div>
        ) : (
          <span
            className={cn(
              "flex h-full items-center gap-2 px-2 text-xs font-medium",
              visible ? "text-sidebar-foreground/80" : "text-sidebar-muted-foreground/60",
              isDropTarget && "text-primary",
            )}
          >
            {props.label}
            <span
              aria-hidden
              className={cn(
                "h-px flex-1 bg-sidebar-border/60",
                visible && "bg-sidebar-foreground/25",
                isDropTarget && "bg-primary/50",
              )}
            />
          </span>
        ))}
    </li>
  );
}

/** A controller per actual row list; folds own their own animation. */
export function SidebarMotionList(props: { children: ReactNode; className?: string }) {
  const scope = useContext(DragScope);
  const scopeRef = useRef(scope);
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- publishes the committed drag scope to a ref the list's ref callback reads when it attaches the motion controller
  useLayoutEffect(() => {
    scopeRef.current = scope;
  });
  const controller = useRef<ReturnType<typeof createSidebarListMotion> | null>(null);
  const shiftGuard = useRef<ReturnType<typeof createSidebarShiftGuard> | null>(null);
  const attach = (node: HTMLUListElement | null) => {
    shiftGuard.current?.dispose();
    shiftGuard.current = node ? createSidebarShiftGuard(node) : null;
    if (controller.current) {
      scopeRef.current?.suspend(controller.current, false);
      controller.current.dispose();
    }
    controller.current = node ? createSidebarListMotion(node) : null;
    if (controller.current) scopeRef.current?.suspend(controller.current, true);
  };
  const baseline = useRef(scope?.baselineKey);
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- records moved rows and drives the list's DOM motion controller after each commit, suspending it when the drop baseline changes
  useLayoutEffect(() => {
    shiftGuard.current?.update();
    if (baseline.current !== scope?.baselineKey) controller.current?.suspend();
    baseline.current = scope?.baselineKey;
    controller.current?.update(!scope?.dragging);
  });
  return (
    <ul ref={attach} className={cn("relative flex flex-col gap-px", props.className)}>
      {props.children}
    </ul>
  );
}

/** Dragged threads: the multi-selection when the picked-up row is part of it. */
function contextDragThreadRefs(key: string | null): ReadonlyArray<ScopedThreadRef> {
  if (key === null) return [];
  const selected = useThreadSelectionStore.getState().selectedThreadKeys;
  const keys = selected.has(key) ? [...selected] : [key];
  return keys.flatMap((candidate) => {
    const ref = parseScopedThreadKey(candidate);
    return ref ? [ref] : [];
  });
}

/** Search results only drag out to a composer as context; nothing drops in the list. */
export function SidebarContextDragList(
  props: ComponentProps<"ul"> & { titleOf: (key: string) => string },
) {
  const { titleOf, children, ...listProps } = props;
  const listRef = useRef<HTMLUListElement | null>(null);
  const keyRef = useRef<string | null>(null);
  const pointerOutsideList = (point: { x: number; y: number }) => {
    const bounds = listRef.current?.getBoundingClientRect();
    return bounds !== undefined && (point.x < bounds.left || point.x > bounds.right);
  };
  const sensors = useSensors(
    useSensor(SidebarPointerSensor, {
      distance: 6,
      onAttach: () => {},
      onFinish: () => {
        keyRef.current = null;
        endThreadContextDrag();
      },
      onMove: (point) => {
        // Results cannot reorder, so their context preview starts inside the list.
        const count = contextDragThreadRefs(keyRef.current).length;
        moveThreadContextDragGhost(point, { title: titleOf(keyRef.current ?? ""), count });
        return true;
      },
      onDrop: (point) => {
        if (!pointerOutsideList(point)) return false;
        dropThreadContext(point, contextDragThreadRefs(keyRef.current));
        return true;
      },
    }),
  );
  return (
    <DndContext
      sensors={sensors}
      autoScroll={false}
      onDragStart={(event) => {
        keyRef.current = String(event.active.id);
      }}
    >
      <ul ref={listRef} {...listProps}>
        {children}
      </ul>
    </DndContext>
  );
}
