import { accountForEnvironment, type AccountSectionContext } from "./accountSections";
import type { EnvironmentId } from "@lecturn/contracts";
import type { MenuAction } from "@react-native-menu/menu";
import * as Arr from "effect/Array";
import * as Order from "effect/Order";

import { msg } from "gt-react-native";

import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import { m, type MessageResolver } from "../../i18n/messages";
import type { WorkspaceEnvironment } from "../../state/workspaceModel";

export interface HomeListFilterMenuEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

export function homeListFilterEnvironments(environments: ReadonlyArray<WorkspaceEnvironment>) {
  return Arr.sort(
    environments
      .filter((environment) => environment.isEnabled)
      .map((environment) => ({
        environmentId: environment.environmentId,
        label: environment.environmentLabel,
        connectionState: environment.connectionState,
      })),
    Order.mapInput(Order.String, (environment: { readonly label: string }) => environment.label),
  );
}

export interface HomeListFilterMenuProject {
  readonly key: string;
  readonly label: string;
}

/** Home and the sidebar's filter menu. Lecturn: environments group per Connect account. */
export function buildHomeListFilterMenuItems(
  props: {
    readonly accountSections?: AccountSectionContext | undefined;
    readonly accountAttention?: ReadonlyMap<string, string> | undefined;
    readonly environments: ReadonlyArray<HomeListFilterMenuEnvironment>;
    readonly projects: ReadonlyArray<HomeListFilterMenuProject>;
    readonly selectedEnvironmentId: EnvironmentId | null;
    readonly selectedProjectKey: string | null;
    readonly onEnvironmentChange: (environmentId: EnvironmentId | null) => void;
    readonly onProjectChange: (projectKey: string | null) => void;
  },
  resolve: MessageResolver = m,
): AppBarMenuItem[] {
  const environmentItem = (environment: HomeListFilterMenuEnvironment): AppBarMenuItem => ({
    id: `environment:${environment.environmentId}`,
    title: environment.label,
    selected: props.selectedEnvironmentId === environment.environmentId,
    onPress: () => props.onEnvironmentChange(environment.environmentId),
  });
  const items: AppBarMenuItem[] = [
    {
      id: "environment",
      title: resolve(msg("Environment", { $context: "filter menu heading" })),
      items: [
        {
          id: "environment:all",
          title: resolve(msg("All environments")),
          subtitle: resolve(msg("Show threads from every environment")),
          selected: props.selectedEnvironmentId === null,
          onPress: () => props.onEnvironmentChange(null),
        },
        ...(props.accountSections
          ? groupAccountFilterEnvironments(
              props.environments,
              props.accountSections,
              props.accountAttention,
              resolve,
            ).map((group) => ({
              id: `account:${group.id}`,
              title: group.label,
              items: group.environments.map(environmentItem),
            }))
          : props.environments.map(environmentItem)),
      ],
    },
  ];

  if (props.projects.length > 0) {
    items.push({
      id: "project",
      title: resolve(msg("Project", { $context: "filter menu heading" })),
      items: [
        {
          id: "project:all",
          title: resolve(msg("All projects")),
          subtitle: resolve(msg("Show threads from every project")),
          selected: props.selectedProjectKey === null,
          onPress: () => props.onProjectChange(null),
        },
        ...props.projects.map((project) => ({
          id: `project:${project.key}`,
          title: project.label,
          selected: props.selectedProjectKey === project.key,
          onPress: () => props.onProjectChange(project.key),
        })),
      ],
    });
  }

  return items;
}

export function groupAccountFilterEnvironments(
  environments: ReadonlyArray<HomeListFilterMenuEnvironment>,
  context: AccountSectionContext,
  attention?: ReadonlyMap<string, string>,
  resolve: MessageResolver = m,
) {
  return [...context.accounts, null]
    .map((account) => ({
      id: account?.accountId ?? "direct",
      label: [
        account?.label ?? resolve(msg("Direct connections")),
        account && !account.signedIn ? resolve(msg("Sign in again")) : "",
        account ? attention?.get(account.accountId) : "",
      ]
        .filter(Boolean)
        .join(" · "),
      environments: environments.filter(
        (environment) =>
          accountForEnvironment(context, environment.environmentId) ===
          (account?.accountId ?? null),
      ),
    }))
    .filter((group) => group.environments.length > 0);
}

/**
 * Environment choices for the workspace Home filter pill (ThreadListFilters).
 * Upstream lists environments flat; with more than one Lecturn Connect account
 * they are grouped per owning account, labelled with sign-in and attention
 * state. Action ids are `JSON.stringify(environmentId)`.
 */
export function buildEnvironmentFilterActions(
  props: {
    readonly environments: ReadonlyArray<HomeListFilterMenuEnvironment>;
    readonly selectedEnvironmentId: EnvironmentId | null;
    readonly accountSections?: AccountSectionContext | undefined;
    readonly accountAttention?: ReadonlyMap<string, string> | undefined;
  },
  resolve: MessageResolver = m,
): MenuAction[] {
  const environmentAction = (environment: HomeListFilterMenuEnvironment): MenuAction => ({
    id: JSON.stringify(environment.environmentId),
    title: environment.label,
    state: environment.environmentId === props.selectedEnvironmentId ? "on" : "off",
  });
  return [
    {
      id: "all",
      title: resolve(msg("All environments")),
      state: props.selectedEnvironmentId === null ? "on" : "off",
    },
    ...(props.accountSections
      ? groupAccountFilterEnvironments(
          props.environments,
          props.accountSections,
          props.accountAttention,
          resolve,
        ).map((group) => ({
          id: `account:${group.id}`,
          title: group.label,
          subactions: group.environments.map(environmentAction),
        }))
      : props.environments.map(environmentAction)),
  ];
}
