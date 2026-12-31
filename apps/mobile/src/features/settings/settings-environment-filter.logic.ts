import { isHiddenInProjectsMode } from "@lecturn/client-runtime/state/app-projects";
import type { ProjectGroup } from "@lecturn/client-runtime/state/project-grouping";
import type { EnvironmentId } from "@lecturn/contracts";

/**
 * Toggles one connected environment in the Settings scope. `null` means every environment.
 * Known offline environments keep their selection when they reconnect.
 */
export function toggleSettingsEnvironment(
  selected: ReadonlySet<EnvironmentId> | null,
  available: readonly { readonly environmentId: EnvironmentId }[],
  toggledId: EnvironmentId,
  known: readonly { readonly environmentId: EnvironmentId }[] = available,
): ReadonlySet<EnvironmentId> | null {
  if (!available.some((entry) => entry.environmentId === toggledId)) return selected;
  const ids = known.map((entry) => entry.environmentId);
  const next = new Set(selected ?? ids);
  if (next.has(toggledId)) next.delete(toggledId);
  else next.add(toggledId);
  return ids.every((id) => next.has(id)) ? null : next;
}

/**
 * The projects the Settings scope menu offers: those on the selected environments that lists show.
 * The Projects page also offers the hidden ones: nowhere else can they be renamed or removed.
 */
export function settingsScopeProjectGroups(
  groups: readonly ProjectGroup[],
  targets: readonly { readonly environmentId: EnvironmentId }[],
  selectedProjectKey: string | null,
  withHidden = false,
): readonly ProjectGroup[] {
  return groups.filter(
    (group) =>
      group.members.some((member) =>
        targets.some((target) => target.environmentId === member.project.environmentId),
      ) &&
      // A hidden project that is already selected stays, so the menu keeps naming it.
      (withHidden ||
        group.key === selectedProjectKey ||
        !group.members.every((member) => isHiddenInProjectsMode(member.project))),
  );
}

export function settingsTargetsForProject<T extends { readonly environmentId: EnvironmentId }>(
  targets: readonly T[],
  group:
    | {
        readonly members: readonly {
          readonly project: { readonly environmentId: EnvironmentId };
        }[];
      }
    | null
    | undefined,
): readonly T[] {
  if (group === null) return targets;
  return targets.filter((target) =>
    group?.members.some((member) => member.project.environmentId === target.environmentId),
  );
}
