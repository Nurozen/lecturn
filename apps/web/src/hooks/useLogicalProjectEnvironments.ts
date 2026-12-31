import { availableScratchWorkspaceRoot } from "@lecturn/client-runtime/operations/projects";
import { isAppProject, isHiddenInProjectsMode } from "@lecturn/client-runtime/state/app-projects";
import { isScratchProject } from "@lecturn/client-runtime/state/projects";
import type { EnvironmentProject } from "@lecturn/client-runtime/state/shell";
import {
  type EnvironmentId,
  type ProjectId,
  resolveEnvironmentMachineKind,
} from "@lecturn/contracts";

import type { EnvironmentOption } from "../components/BranchToolbar.logic";
import {
  deriveLogicalProjectKeyFromSettings,
  type ProjectGroupingSettings,
  selectProjectGroupingSettings,
} from "@lecturn/client-runtime/state/project-grouping";
import { useProjects } from "../state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";
import { useClientSettings } from "./useSettings";

/**
 * One project per environment in the active project's group. An app project or archived Stave space
 * on the same repository is not a copy to switch to, and an app project has no copies at all.
 */
export function logicalProjectCopies<Project extends EnvironmentProject>(
  activeProject: Project,
  projects: ReadonlyArray<Project>,
  settings: ProjectGroupingSettings,
): ReadonlyArray<Project> {
  const isActive = (project: Project) =>
    project.environmentId === activeProject.environmentId && project.id === activeProject.id;
  const logicalKey = deriveLogicalProjectKeyFromSettings(activeProject, settings);
  const copies = new Map<EnvironmentId, Project>();
  for (const project of projects) {
    if (copies.has(project.environmentId)) continue;
    if (!isActive(project) && (isAppProject(activeProject) || isHiddenInProjectsMode(project)))
      continue;
    if (deriveLogicalProjectKeyFromSettings(project, settings) !== logicalKey) continue;
    copies.set(project.environmentId, project);
  }
  return [...copies.values()];
}

export function useLogicalProjectEnvironments(
  activeProject: EnvironmentProject | null,
  scratchDraft: boolean,
): readonly EnvironmentOption[] {
  const { environments } = useEnvironments();
  const allProjects = useProjects();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);

  if (!activeProject) return [];
  const environmentById = new Map(
    environments.map((environment) => [environment.environmentId, environment]),
  );
  const envs: EnvironmentOption[] = [];
  const pushEnvironment = (environmentId: EnvironmentId, projectId: ProjectId | null) => {
    const environment = environmentById.get(environmentId) ?? null;
    envs.push({
      environmentId,
      projectId,
      label: environment?.label ?? environmentId,
      isPrimary: environmentId === primaryEnvironmentId,
      machine: resolveEnvironmentMachineKind(environment?.serverConfig ?? null),
    });
  };
  if (scratchDraft) {
    for (const environment of environments) {
      const scratchRoot = availableScratchWorkspaceRoot(
        environment.connection.phase,
        environment.serverConfig,
      );
      if (scratchRoot === null && environment.environmentId !== activeProject.environmentId)
        continue;
      const scratchProject =
        environment.environmentId === activeProject.environmentId
          ? activeProject
          : allProjects.find(
              (p) =>
                p.environmentId === environment.environmentId && isScratchProject(p, scratchRoot),
            );
      pushEnvironment(environment.environmentId, scratchProject?.id ?? null);
    }
  } else {
    for (const copy of logicalProjectCopies(activeProject, allProjects, projectGroupingSettings)) {
      pushEnvironment(copy.environmentId, copy.id);
    }
  }
  envs.sort((a, b) => {
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
    return a.label.localeCompare(b.label);
  });
  return envs;
}
