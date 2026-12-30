import { isHomeSquireItem } from "../squires/squireHomeItems.logic";
import { buildSidebarHierarchy, type SidebarHierarchyLine } from "../threads/sidebar-hierarchy";
import { isThreadListV2ListItem, threadListV2ListItemsAreEqual } from "../threads/threadListV2";
import { accountSectionFrames, type AccountSectionFrame } from "./accountSectionFrames";
import { homeListItemsAreEqual, type HomeHierarchyV2Item } from "./homeListItems";

/** What a row draws because of the rows around it. */
export interface HomeRowPlacement {
  readonly frame: AccountSectionFrame | undefined;
  readonly guides: readonly SidebarHierarchyLine[] | undefined;
  readonly surfaceColor: string | undefined;
}

export type PlacedHomeHierarchyItem = HomeHierarchyV2Item & {
  readonly placement: HomeRowPlacement;
};

/**
 * Put each row's placement on its item: the list redraws a row only when its item changes, and a
 * row that arrives, leaves or folds changes how the row before it ends.
 */
export function placeHomeHierarchyRows(
  items: ReadonlyArray<HomeHierarchyV2Item>,
  surfaceColors: ReadonlyMap<string, string>,
): ReadonlyArray<PlacedHomeHierarchyItem> {
  const frames = accountSectionFrames(items);
  const guides = buildSidebarHierarchy(items);
  return items.map((item) => ({
    ...item,
    placement: {
      frame: frames.get(item.key),
      guides: guides.get(item.key),
      surfaceColor: surfaceColors.get(item.key),
    },
  }));
}

function placementsAreEqual(previous: HomeRowPlacement, placement: HomeRowPlacement): boolean {
  return (
    previous.surfaceColor === placement.surfaceColor &&
    previous.frame?.first === placement.frame?.first &&
    previous.frame?.last === placement.frame?.last &&
    previous.guides?.length === placement.guides?.length &&
    (previous.guides ?? []).every((line, index) => {
      const next = placement.guides?.[index];
      return line.level === next?.level && line.continues === next.continues;
    })
  );
}

export function homeHierarchyRowsAreEqual(
  previous: PlacedHomeHierarchyItem,
  item: PlacedHomeHierarchyItem,
): boolean {
  if (previous.depth !== item.depth) return false;
  if (!placementsAreEqual(previous.placement, item.placement)) return false;
  if (isThreadListV2ListItem(previous) && isThreadListV2ListItem(item)) {
    if (previous.type === "v2-settled-shelf" && item.type === "v2-settled-shelf") {
      if (previous.groupKey !== item.groupKey) return false;
    }
    if (previous.settledBranch !== item.settledBranch) return false;
    return threadListV2ListItemsAreEqual(previous, item);
  }
  if (
    (previous.type === "header" || previous.type === "account-header") &&
    (item.type === "header" || item.type === "account-header")
  ) {
    return homeListItemsAreEqual(previous, item);
  }
  // Lecturn: Squires-section rows compare by structure; their state is read per row.
  if (isHomeSquireItem(previous) && isHomeSquireItem(item)) {
    return homeListItemsAreEqual(previous, item);
  }
  return false;
}
