import { T, useGT } from "gt-react";
import { FolderIcon } from "lucide-react";

import { useThreadSelectionStore } from "../../threadSelectionStore";
import { useUiStateStore } from "../../uiStateStore";
import { SidebarScopeTrigger } from "../sidebar/SidebarScopeRow";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";
import { AppIcon } from "./AppIcon";
import { resolveAppsSidebarScope } from "./AppsSidebar.logic";
import { useAppsSidebarApps } from "./useAppsSidebarApps";

interface AppScopeItem {
  readonly value: string;
  readonly label: string;
  readonly iconDataUrl: string | null;
}

const ALL_APPS_VALUE = "all";

/** Apps mode's scope row picker: every app, or one app with its header and workspaces. */
export function AppsScopePicker() {
  const gt = useGT();
  const apps = useAppsSidebarApps({ withThreads: false });
  const scopeKey = useUiStateStore((state) => state.sidebarAppScopeKey);
  const setScopeKey = useUiStateStore((state) => state.setSidebarAppScopeKey);
  const clearSelection = useThreadSelectionStore((state) => state.clearSelection);
  const selected = resolveAppsSidebarScope(apps, scopeKey);
  const allApps: AppScopeItem = {
    value: ALL_APPS_VALUE,
    label: gt("All apps"),
    iconDataUrl: null,
  };
  const items: AppScopeItem[] = [
    allApps,
    ...apps.map((app) => ({ value: app.appId, label: app.name, iconDataUrl: app.iconDataUrl })),
  ];
  const selectedItem = items.find((item) => item.value === selected?.appId) ?? allApps;

  return (
    <Combobox
      items={items}
      autoHighlight
      itemToStringLabel={(item) => item.label}
      isItemEqualToValue={(a, b) => a.value === b.value}
      value={selectedItem}
      onValueChange={(item) => {
        if (!item) return;
        clearSelection();
        setScopeKey(item.value === ALL_APPS_VALUE ? null : item.value);
      }}
    >
      <ComboboxTrigger
        render={
          <SidebarScopeTrigger
            kind="apps"
            selectedLabel={selected === null ? null : selectedItem.label}
            icon={
              selected === null ? undefined : <AppIcon iconDataUrl={selectedItem.iconDataUrl} />
            }
          />
        }
      />
      <ComboboxPopup
        align="start"
        className="max-w-[min(18rem,var(--available-width))] overflow-hidden"
      >
        <ComboboxSearchInput aria-label={gt("Search apps")} placeholder={gt("Search apps...")} />
        <ComboboxEmpty>
          <T>No matching apps.</T>
        </ComboboxEmpty>
        <ComboboxList>
          {(item: AppScopeItem) => (
            <ComboboxItem key={item.value} hideIndicator value={item}>
              {item.value === ALL_APPS_VALUE ? (
                <FolderIcon aria-hidden className="size-4 shrink-0" />
              ) : (
                <AppIcon iconDataUrl={item.iconDataUrl} />
              )}
              <span className="min-w-0 flex-1 truncate text-sm">{item.label}</span>
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}
