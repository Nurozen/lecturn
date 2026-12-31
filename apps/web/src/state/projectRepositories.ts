import { isAppProject } from "@lecturn/client-runtime/state/app-projects";
import { isStaveProject } from "@lecturn/client-runtime/state/projectGit";
import type { EnvironmentProject } from "@lecturn/client-runtime/state/shell";

/**
 * Whether the web app offers repositories tracked beside a project's own folder. A Stave space gets
 * its repositories from its manifest, and an app's project belongs to the app.
 */
export function offersProjectRepositories(
  project: Pick<EnvironmentProject, "workspaceRoot" | "stave" | "appBinding"> | null | undefined,
): boolean {
  return project != null && !isStaveProject(project) && !isAppProject(project);
}
