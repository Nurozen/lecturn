import { useAtomValue } from "@effect/atom-react";
import type { SquireSnapshotEntry } from "@lecturn/client-runtime/state/squire";
import {
  SQUIRE_UNDO_WINDOW_MAX_SECONDS,
  SquireSweepSettings,
  type EnvironmentId,
  type SquireId,
  type SquirePermissionLevel,
  type SquirePermissions,
  type ThreadId,
} from "@lecturn/contracts";
import * as Schema from "effect/Schema";
import { msg, useGT } from "gt-react";

import { useThreadShell } from "../../../state/entities";
import { squireEnvironment } from "../../../state/squires";
import { Alert, AlertDescription } from "../../ui/alert";
import { Input } from "../../ui/input";
import { Switch } from "../../ui/switch";
import { SQUIRE_DEFAULT_DIGEST, SQUIRE_MIN_SWEEP_INTERVAL_HOURS } from "./squireSetup.logic";
import type { SetupFieldsProps } from "./SquireSetupBasics";
import { SquireSweepAcceptance } from "./SquireLeadSweep";
import {
  SetupNumber,
  SetupRow,
  SetupSection,
  SetupSegmented,
  setupOptions,
} from "./SquireSetupLayout";

const LEVELS = setupOptions<SquirePermissionLevel>(["off", "recommend", "auto"], {
  off: msg("Off", { $context: "Squire permission level" }),
  recommend: msg("Recommend", { $context: "Squire permission level" }),
  auto: msg("Auto", { $context: "Squire permission level" }),
});
const DEFAULT_SWEEP = Schema.decodeSync(SquireSweepSettings)({});

export function SquireEventsSection(props: SetupFieldsProps) {
  const gt = useGT();
  const { draft, update, disabled } = props;
  const toggle =
    (key: "turnFinished" | "threadStopped" | "waitingOnUser" | "pullRequestChanged") =>
    (checked: boolean) =>
      update({ events: { ...draft.events, [key]: checked } });
  const rows = [
    ["turnFinished", gt("A turn finishes")],
    ["threadStopped", gt("A thread stops or fails")],
    ["waitingOnUser", gt("A thread waits on you")],
    ["pullRequestChanged", gt("A pull request changes")],
  ] as const;
  return (
    <SetupSection title={gt("Wakes on")}>
      {rows.map(([key, label]) => (
        <SetupRow key={key} label={label}>
          <Switch
            aria-label={label}
            checked={draft.events[key]}
            disabled={disabled}
            onCheckedChange={toggle(key)}
          />
        </SetupRow>
      ))}
      <SetupRow
        label={gt("Waiting counts after")}
        description={gt("Before a waiting thread wakes it.")}
      >
        <SetupNumber
          label={gt("Waiting threshold")}
          value={draft.events.waitingThresholdMinutes}
          min={1}
          max={24 * 60}
          unit={gt("min", { $context: "unit, minutes" })}
          disabled={disabled || !draft.events.waitingOnUser}
          onChange={(minutes) =>
            update({ events: { ...draft.events, waitingThresholdMinutes: minutes } })
          }
        />
      </SetupRow>
    </SetupSection>
  );
}

export function SquirePermissionsSection(
  props: SetupFieldsProps & {
    readonly environmentId: EnvironmentId;
    readonly isLead: boolean;
    readonly entry: SquireSnapshotEntry | null;
  },
) {
  const gt = useGT();
  const { draft, update, disabled, isLead, entry } = props;
  const set = (patch: Partial<SquirePermissions>) =>
    update({ permissions: { ...draft.permissions, ...patch } });
  const conflicts = entry?.conflicts ?? [];
  return (
    <SetupSection
      title={gt("Permissions")}
      description={gt("Recommend asks you first. Auto acts, with the undo window to stop it.")}
    >
      <SetupRow label={gt("Steer threads")}>
        <SetupSegmented
          label={gt("Steer threads")}
          value={draft.permissions.steer}
          options={LEVELS}
          disabled={disabled}
          onChange={(steer) => set({ steer })}
        />
      </SetupRow>
      {draft.permissions.steer === "auto" && conflicts.length > 0 ? (
        <SteerConflicts
          environmentId={props.environmentId}
          name={draft.name.trim()}
          conflicts={conflicts}
        />
      ) : null}
      <SetupRow label={gt("Create threads")}>
        <SetupSegmented
          label={gt("Create threads")}
          value={draft.permissions.createThread}
          options={LEVELS}
          disabled={disabled}
          onChange={(createThread) => set({ createThread })}
        />
      </SetupRow>
      {isLead ? (
        <SetupRow
          label={gt("Manage Squires")}
          description={gt("Pause, resume, rescope, and forward.")}
        >
          <SetupSegmented
            label={gt("Manage Squires")}
            value={draft.permissions.manageSquires ?? "recommend"}
            options={LEVELS}
            disabled={disabled}
            onChange={(manageSquires) => set({ manageSquires })}
          />
        </SetupRow>
      ) : null}
      <SetupRow label={gt("Notify me")}>
        <Switch
          aria-label={gt("Notify me")}
          checked={draft.permissions.notify === "on"}
          disabled={disabled}
          onCheckedChange={(checked) => set({ notify: checked ? "on" : "off" })}
        />
      </SetupRow>
    </SetupSection>
  );
}

/** One Squire holds steer Auto per thread; the earliest-created one keeps it. */
function SteerConflicts(props: {
  readonly environmentId: EnvironmentId;
  /** Empty until the Squire has a name. */
  readonly name: string;
  readonly conflicts: SquireSnapshotEntry["conflicts"];
}) {
  const gt = useGT();
  return (
    <Alert variant="warning">
      <AlertDescription>
        <p>
          {props.name === ""
            ? gt(
                "{count, plural, =1 {This Squire stays Recommend on this thread, where another Squire already holds Auto:} other {This Squire stays Recommend on these threads, where another Squire already holds Auto:}}",
                { count: props.conflicts.length },
              )
            : gt(
                "{count, plural, =1 {{name} stays Recommend on this thread, where another Squire already holds Auto:} other {{name} stays Recommend on these threads, where another Squire already holds Auto:}}",
                { name: props.name, count: props.conflicts.length },
              )}
        </p>
        <ul className="mt-1 flex flex-col gap-0.5">
          {props.conflicts.map((conflict) => (
            <ConflictLine
              key={conflict.threadId}
              environmentId={props.environmentId}
              threadId={conflict.threadId}
              holderId={conflict.autoHolderSquireId}
            />
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

function ConflictLine(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly holderId: SquireId;
}) {
  const gt = useGT();
  const shell = useThreadShell({ environmentId: props.environmentId, threadId: props.threadId });
  const holder = useAtomValue(squireEnvironment.entry(props.environmentId, props.holderId));
  const holderName = holder?.squire.name;
  return (
    <li className="truncate">
      {shell?.title ?? gt("A thread")} ·{" "}
      {holderName === undefined
        ? gt("another Squire holds Auto")
        : gt("{name} holds Auto", { name: holderName })}
    </li>
  );
}

export function SquireBudgetsSection(
  props: SetupFieldsProps & { readonly entry: SquireSnapshotEntry | null },
) {
  const gt = useGT();
  const { draft, update, disabled, entry } = props;
  const set = (patch: Partial<SetupFieldsProps["draft"]["budgets"]>) =>
    update({ budgets: { ...draft.budgets, ...patch } });
  const left = (count: number | undefined) =>
    count === undefined ? undefined : gt("{count} left today", { count });
  return (
    <SetupSection
      title={gt("Budgets")}
      description={
        entry?.budget.recommendingUntil === undefined
          ? gt("Past a budget it recommends instead of acting.")
          : gt("Budget reached: recommending only for now.")
      }
    >
      <SetupRow label={gt("Steers a day")} description={left(entry?.budget.steersLeft)}>
        <SetupNumber
          label={gt("Steers a day")}
          value={draft.budgets.steersPerDay}
          min={0}
          max={500}
          disabled={disabled}
          onChange={(steersPerDay) => set({ steersPerDay })}
        />
      </SetupRow>
      <SetupRow label={gt("Steers per thread an hour")}>
        <SetupNumber
          label={gt("Steers per thread an hour")}
          value={draft.budgets.steersPerThreadPerHour}
          min={0}
          max={60}
          disabled={disabled}
          onChange={(steersPerThreadPerHour) => set({ steersPerThreadPerHour })}
        />
      </SetupRow>
      <SetupRow label={gt("New threads a day")} description={left(entry?.budget.threadsLeft)}>
        <SetupNumber
          label={gt("New threads a day")}
          value={draft.budgets.threadsPerDay}
          min={0}
          max={100}
          disabled={disabled}
          onChange={(threadsPerDay) => set({ threadsPerDay })}
        />
      </SetupRow>
      <SetupRow label={gt("Messages a day")} description={gt("To other Squires and rooms.")}>
        <SetupNumber
          label={gt("Messages a day")}
          value={draft.budgets.messagesPerDay}
          min={0}
          max={500}
          disabled={disabled}
          onChange={(messagesPerDay) => set({ messagesPerDay })}
        />
      </SetupRow>
      <SetupRow
        label={gt("Undo window")}
        description={gt("How long an Auto action waits before it runs.")}
      >
        <SetupNumber
          label={gt("Undo window")}
          value={draft.undoWindowSeconds}
          min={0}
          max={SQUIRE_UNDO_WINDOW_MAX_SECONDS}
          unit={gt("s", { $context: "unit, seconds" })}
          disabled={disabled}
          onChange={(undoWindowSeconds) => update({ undoWindowSeconds })}
        />
      </SetupRow>
    </SetupSection>
  );
}

export function SquireDigestSection(props: SetupFieldsProps) {
  const gt = useGT();
  const { draft, update, disabled } = props;
  const digest = draft.digest;
  return (
    <SetupSection
      title={gt("Daily digest")}
      description={gt("What moved, what is blocked, and what waits.")}
    >
      <SetupRow label={gt("Send a digest")}>
        <Switch
          aria-label={gt("Send a digest")}
          checked={digest !== null}
          disabled={disabled}
          onCheckedChange={(checked) => update({ digest: checked ? SQUIRE_DEFAULT_DIGEST : null })}
        />
      </SetupRow>
      {digest === null ? null : (
        <>
          <SetupRow label={gt("At", { $context: "label, the time of day" })}>
            <Input
              type="time"
              aria-label={gt("Digest time")}
              size="sm"
              className="w-28"
              value={digest.time}
              disabled={disabled}
              onChange={(event) => {
                if (/^\d{2}:\d{2}$/.test(event.target.value)) {
                  update({ digest: { ...digest, time: event.target.value } });
                }
              }}
            />
          </SetupRow>
          <SetupRow label={gt("Push to my phone")}>
            <Switch
              aria-label={gt("Push the digest")}
              checked={digest.push}
              disabled={disabled}
              onCheckedChange={(push) => update({ digest: { ...digest, push } })}
            />
          </SetupRow>
        </>
      )}
    </SetupSection>
  );
}

type SweepKind = SquireSweepSettings["schedule"]["kind"];
const SWEEP_KINDS: ReadonlyArray<{ readonly value: SweepKind; readonly label: string }> = [
  { value: "off", label: msg("Off", { $context: "how often the sweep runs" }) },
  { value: "daily", label: msg("Daily", { $context: "how often the sweep runs" }) },
  { value: "interval", label: msg("Every few hours") },
];

/** The Lead's find-work sweep. */
export function SquireSweepSection(
  props: SetupFieldsProps & { readonly environmentId: EnvironmentId; readonly leadId: SquireId },
) {
  const gt = useGT();
  const { draft, update, disabled } = props;
  const sweep = draft.sweep ?? DEFAULT_SWEEP;
  const set = (patch: Partial<SquireSweepSettings>) => update({ sweep: { ...sweep, ...patch } });
  const { schedule } = sweep;
  return (
    <SetupSection
      title={gt("Sweep")}
      description={gt("Looks for idle pull requests and failing checks nobody is working on.")}
    >
      <SetupRow label={gt("Runs", { $context: "label, when it runs" })}>
        <SetupSegmented
          label={gt("Sweep schedule")}
          value={schedule.kind}
          options={SWEEP_KINDS}
          disabled={disabled}
          onChange={(kind) =>
            set({
              schedule:
                kind === "interval"
                  ? { kind, hours: Math.max(SQUIRE_MIN_SWEEP_INTERVAL_HOURS, 6) }
                  : { kind },
            })
          }
        />
      </SetupRow>
      {schedule.kind === "interval" ? (
        <SetupRow label={gt("Every", { $context: "label, how often it runs" })}>
          <SetupNumber
            label={gt("Sweep interval")}
            value={schedule.hours}
            min={SQUIRE_MIN_SWEEP_INTERVAL_HOURS}
            max={24}
            unit={gt("h", { $context: "unit, hours" })}
            disabled={disabled}
            onChange={(hours) => set({ schedule: { kind: "interval", hours } })}
          />
        </SetupRow>
      ) : null}
      {schedule.kind === "off" ? null : (
        <>
          <SetupRow label={gt("Sweeps a day")}>
            <SetupNumber
              label={gt("Sweeps a day")}
              value={sweep.sweepsPerDay}
              min={0}
              max={24}
              disabled={disabled}
              onChange={(sweepsPerDay) => set({ sweepsPerDay })}
            />
          </SetupRow>
          <SetupRow label={gt("Findings a sweep")}>
            <SetupNumber
              label={gt("Findings a sweep")}
              value={sweep.findingsPerSweep}
              min={0}
              max={20}
              disabled={disabled}
              onChange={(findingsPerSweep) => set({ findingsPerSweep })}
            />
          </SetupRow>
          <SetupRow label={gt("Findings a day")}>
            <SetupNumber
              label={gt("Findings a day")}
              value={sweep.findingsPerDay}
              min={0}
              max={50}
              disabled={disabled}
              onChange={(findingsPerDay) => set({ findingsPerDay })}
            />
          </SetupRow>
        </>
      )}
      <SquireSweepAcceptance environmentId={props.environmentId} leadId={props.leadId} />
    </SetupSection>
  );
}
