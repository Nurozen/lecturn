import { useAtomValue } from "@effect/atom-react";
import {
  buildAddProjectRemoteSourceReadiness,
  isSourceControlProviderOffered,
} from "@lecturn/client-runtime/operations/projects";
import { sourceControlClients } from "@lecturn/client-runtime/source-control-clients";
import { EnvironmentId, type SourceControlProviderKind } from "@lecturn/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { sourceControlEnvironment } from "../../../state/sourceControl";
import type { ScopedMobileSettingsTarget } from "../settings-scoped-server";
import { SettingsSection } from "./SettingsSection";
import { SettingsSwitchRow } from "./SettingsSwitchRow";

const readinessAtom = Atom.family((environmentIds: string) =>
  Atom.make((get) =>
    environmentIds.split(",").map((environmentId) =>
      buildAddProjectRemoteSourceReadiness(
        environmentId === ""
          ? null
          : AsyncResult.getOrElse(
              get(
                sourceControlEnvironment.discovery({
                  environmentId: EnvironmentId.make(environmentId),
                  input: {},
                }),
              ),
              () => null,
            ),
      ),
    ),
  ),
);

/** Which hosts Add project and Publish offer on the selected environments. */
export function ProjectSourcesSection(props: {
  readonly targets: readonly ScopedMobileSettingsTarget[];
  readonly disabled: boolean;
  readonly onChange: (kind: SourceControlProviderKind, offered: boolean) => void;
}) {
  const readiness = useAtomValue(
    readinessAtom(props.targets.map((target) => target.environment.environmentId).join(",")),
  );
  return (
    <SettingsSection title="Project sources">
      {sourceControlClients.definitions.map((definition) => {
        const offered = props.targets.map((target, index) =>
          isSourceControlProviderOffered(
            target.settings.offeredSourceControlProviders,
            definition.kind,
            readiness[index]!(definition.kind).ready,
          ),
        );
        return (
          <SettingsSwitchRow
            key={definition.kind}
            label={definition.pickerLabel}
            value={offered.every((value) => value === offered[0]) ? offered[0]! : null}
            disabled={props.disabled}
            onValueChange={(value) => props.onChange(definition.kind, value)}
          />
        );
      })}
    </SettingsSection>
  );
}
