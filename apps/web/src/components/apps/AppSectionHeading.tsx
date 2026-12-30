import { msg, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, ClockIcon, PinIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import type { AppsSidebarSections } from "./AppsSidebar.logic";

const SECTION_LABELS: Readonly<Record<keyof AppsSidebarSections, string>> = {
  pinned: msg("Pinned", { $context: "sidebar section" }),
  active: msg("Active", { $context: "sidebar section" }),
  settled: msg("Settled", { $context: "sidebar section" }),
};

/**
 * A visible section heading in an app workspace. Projects mode marks the same sections
 * with invisible drag boundaries; Apps mode has no drag and names them instead.
 */
export function AppSectionHeading({
  section,
  count,
  collapsed,
  workspaceName,
  onToggle,
}: {
  readonly section: keyof AppsSidebarSections;
  readonly count: number;
  readonly collapsed: boolean;
  readonly workspaceName: string;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const label = useMessages()(SECTION_LABELS[section]);
  const settled = section === "settled";
  const Icon = settled ? ClockIcon : PinIcon;
  return (
    <div className="pt-2" data-testid="app-section-heading" data-section={section}>
      <button
        type="button"
        data-thread-selection-safe
        data-lecturn-hover
        aria-expanded={!collapsed}
        aria-label={
          section === "pinned"
            ? gt("Pinned threads in {project} ({count})", { project: workspaceName, count })
            : section === "active"
              ? gt("Active threads in {project} ({count})", { project: workspaceName, count })
              : gt("Settled threads in {project} ({count})", { project: workspaceName, count })
        }
        onClick={onToggle}
        className={cn(
          "flex h-7 w-full items-center gap-1.5 rounded px-1 text-left text-xs font-medium",
          settled ? "lecturn-settled-label" : "text-sidebar-foreground/80",
        )}
      >
        <Icon aria-hidden data-testid="app-section-heading-icon" className="size-3.5 shrink-0" />
        <span data-testid="app-section-heading-label" className="inline-flex items-center gap-1.5">
          <span>{label}</span>
          {settled ? <span className="tabular-nums">({count})</span> : null}
        </span>
        {settled ? null : (
          <ChevronDownIcon
            aria-hidden
            data-testid="app-section-heading-chevron"
            className={cn("lecturn-hierarchy-chevron size-3.5", collapsed && "-rotate-90")}
          />
        )}
      </button>
    </div>
  );
}
