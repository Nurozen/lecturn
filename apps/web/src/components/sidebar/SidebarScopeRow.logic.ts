import { msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";

export type SidebarScopeKind = "projects" | "apps";

const SCOPE_COPY = {
  projects: {
    all: msg("All projects"),
    add: msg("Add project"),
    untitled: msg("Untitled project"),
    filter: msg("Filter threads by project"),
    filterSelected: (name: string) => msg("Filter threads by project: {name}", { name }),
  },
  apps: {
    all: msg("All apps"),
    add: msg("Add app"),
    untitled: msg("Untitled app"),
    filter: msg("Filter threads by app"),
    filterSelected: (name: string) => msg("Filter threads by app: {name}", { name }),
  },
} as const satisfies Record<
  SidebarScopeKind,
  {
    all: string;
    add: string;
    untitled: string;
    filter: string;
    filterSelected: (name: string) => string;
  }
>;

export interface SidebarScopeRowModel {
  readonly label: string;
  readonly triggerLabel: string;
  readonly addLabel: string;
}

export function sidebarScopeRowModel(
  input: {
    readonly kind: SidebarScopeKind;
    /** Display name of the selected scope; null when the row shows every scope. */
    readonly selectedLabel: string | null;
  },
  resolve: MessageResolver,
): SidebarScopeRowModel {
  const copy = SCOPE_COPY[input.kind];
  // A blank name must not read as "All ...": the list is still narrowed.
  const selected =
    input.selectedLabel === null ? null : input.selectedLabel.trim() || resolve(copy.untitled);
  return {
    label: selected ?? resolve(copy.all),
    // The visible label already names the scope; the accessible name keeps the
    // action so screen readers announce what activating the row does.
    triggerLabel: resolve(selected ? copy.filterSelected(selected) : copy.filter),
    addLabel: resolve(copy.add),
  };
}
