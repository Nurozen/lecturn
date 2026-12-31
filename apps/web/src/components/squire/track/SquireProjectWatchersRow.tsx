import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, StaveProjectInfo } from "@lecturn/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { squireEnvironment, useSquireEnvironmentState } from "../../../state/squires";
import { SettingsRow } from "../../settings/settingsLayout";
import { Button } from "../../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../ui/menu";
import { squireContainerTarget } from "./readSquireTrack";
import { squireTrackers, squireTrackGrant, squireTracksTarget } from "./squireTrack.logic";
import { useSquireTrack } from "./useSquireTrack";

/**
 * "Squires watching this project" in project settings, the project entry point in flat mode,
 * which has no project rows to open a menu on.
 */
export function SquireProjectWatchersRow(props: {
  readonly environmentId: EnvironmentId;
  readonly project: {
    readonly id: string;
    readonly stave?: Pick<StaveProjectInfo, "spaceId" | "isSaga"> | null | undefined;
  };
}) {
  const gt = useGT();
  const { environmentId } = props;
  const state = useSquireEnvironmentState(environmentId);
  const canTrack = useAtomValue(squireEnvironment.track.permissionAtom(environmentId));
  const canUntrack = useAtomValue(squireEnvironment.untrack.permissionAtom(environmentId));
  const { run } = useSquireTrack();
  const [pending, setPending] = useState(false);
  if (state === null) return null;
  const trackers = squireTrackers(state.squires);
  if (trackers.length === 0) return null;
  const target = squireContainerTarget(props.project);
  const rows = trackers.map((tracker) => ({
    tracker,
    tracked: squireTracksTarget(tracker.grants, target),
  }));
  const watching = rows.filter((row) => row.tracked).map((row) => row.tracker.name);
  const offered = rows.filter((row) => (row.tracked ? canUntrack : canTrack));
  const unwatched =
    target.kind === "project"
      ? gt("No Squire watches this project.")
      : target.kind === "staveSaga"
        ? gt("No Squire watches this saga.")
        : gt("No Squire watches this space.");

  const choose = async (row: (typeof rows)[number]) => {
    setPending(true);
    await run(
      environmentId,
      { action: row.tracked ? "untrack" : "track", squireId: row.tracker.id },
      [squireTrackGrant(target)],
    );
    setPending(false);
  };

  return (
    <SettingsRow
      title={gt("Squires watching this project")}
      description={watching.length > 0 ? watching.join(", ") : unwatched}
      control={
        offered.length > 0 ? (
          <Menu>
            <MenuTrigger
              render={
                <Button size="sm" variant="outline" disabled={pending}>
                  <T context="verb, button">Change</T>
                </Button>
              }
            />
            <MenuPopup align="end">
              {offered.map((row) => (
                <MenuItem key={row.tracker.id} onClick={() => void choose(row)}>
                  {row.tracked
                    ? gt("Stop tracking ({name})", { name: row.tracker.name })
                    : gt("Track with {name}", { name: row.tracker.name })}
                </MenuItem>
              ))}
            </MenuPopup>
          </Menu>
        ) : null
      }
    />
  );
}
