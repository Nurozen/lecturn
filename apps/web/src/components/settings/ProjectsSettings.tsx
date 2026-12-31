import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId } from "@lecturn/contracts";
import { T, useGT } from "gt-react";
import { LayersIcon } from "lucide-react";

import { accountByEnvironmentIdAtom } from "../../cloud/connectAccounts";
import { AccountSurface } from "../AccountSurface";
import { Button } from "../ui/button";
import { ProjectSettingsPanel } from "./ProjectSettingsPanel";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsScopeNotice } from "./SettingsScopeNotice";
import { SettingsPageContainer } from "./settingsLayout";
import { ALL_ENVIRONMENTS_VALUE, selectEnvironmentAxis } from "./settingsScopeAxis";

export function ProjectsSettings() {
  const gt = useGT();
  const { search: value, scope, selectScope } = useSettingsScope();
  const owners = useAtomValue(accountByEnvironmentIdAtom);
  // The page takes the owning account's surface when every selected member
  // belongs to one account.
  const selectedOwners = new Set(scope.members.map((member) => owners.get(member.environmentId)));
  const surfaceEnvironmentId =
    selectedOwners.size === 1 ? (scope.members[0]?.environmentId ?? null) : null;
  const unavailable =
    scope.kind === "unavailable" ? (
      <SettingsPageContainer>
        <div className="flex flex-col items-start gap-3">
          <p className="text-sm text-muted-foreground">{scope.message}</p>
          {value.machine || value.checkout ? (
            <Button
              variant="outline"
              size="xs"
              onClick={() => selectScope(selectEnvironmentAxis(value, ALL_ENVIRONMENTS_VALUE))}
            >
              <LayersIcon />
              <T>Show all environments</T>
            </Button>
          ) : null}
        </div>
      </SettingsPageContainer>
    ) : null;
  // Keep the panel mounted so it can follow members when regrouping changes the project key.
  const projectScope =
    scope.kind === "project" ||
    scope.kind === "checkout" ||
    (scope.kind === "unavailable" &&
      (scope.reason === "project-missing" || scope.reason === "checkout-missing"));
  return (
    <AccountSurface
      environmentId={surfaceEnvironmentId}
      className="lecturn-settings-surface lecturn-project-settings flex min-h-0 flex-1 flex-col"
    >
      {value.project && projectScope ? (
        <ProjectSettingsPanel
          projectKey={value.project}
          environmentId={value.machine ? EnvironmentId.make(value.machine) : null}
          checkoutKey={value.checkout ?? null}
          unavailable={unavailable}
        />
      ) : unavailable ? (
        unavailable
      ) : (
        <SettingsScopeNotice target="project">
          {gt("Choose a project to manage its name, icon, checkouts and actions.")}
        </SettingsScopeNotice>
      )}
    </AccountSurface>
  );
}
