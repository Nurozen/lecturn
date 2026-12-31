import { useAtomValue } from "@effect/atom-react";
import { webhookAddress } from "@lecturn/client-runtime/webhook-address";
import type { EnvironmentId, Squire, SquireTrigger } from "@lecturn/contracts";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { ChevronRightIcon, CopyIcon, PlusIcon } from "lucide-react";
import { useReducer, useState } from "react";

import { requestConfirmDialog } from "../../../confirmDialog";
import { useCopyToClipboard, type ClipboardTarget } from "../../../hooks/useCopyToClipboard";
import { useClientSettings } from "../../../hooks/useSettings";
import { randomUUID } from "../../../lib/utils";
import { useEnvironmentHttpBaseUrl } from "../../../state/environments";
import { useEnvironmentQuery } from "../../../state/query";
import { squireEnvironment, useSquireEnvironmentState } from "../../../state/squires";
import { useAtomCommand } from "../../../state/use-atom-command";
import { formatDayAwareTimestamp, resolveHour12 } from "../../../timestampFormat";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../../ui/alert";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../../ui/collapsible";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../ui/dialog";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { NumberField, NumberFieldGroup, NumberFieldInput } from "../../ui/number-field";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Spinner } from "../../ui/spinner";
import { Textarea } from "../../ui/textarea";
import {
  EMPTY_SQUIRE_TRIGGER_DRAFT,
  squireCanAddTrigger,
  squireSecretRevealReducer,
  squireTriggerControls,
  squireTriggerDraftInput,
  squireTriggerLimitText,
  squireTriggerRunLabel,
  squireTriggerSentence,
  squireTriggerTestText,
  squireWebhookPath,
  type SquireSecretReveal,
  type SquireSecretRevealAction,
  type SquireTriggerDraft,
} from "./squireSetupAutomation.logic";

const SCHEDULE_KIND_ITEMS = [
  { value: "daily", label: msg("At a time of day") },
  { value: "interval", label: msg("Every few hours") },
] as const;

const WEBHOOK_URL_TARGET: ClipboardTarget = {
  target: "webhook URL",
  unavailableMessage: msg("Clipboard API is unavailable while copying webhook URL."),
  failureMessage: msg("Failed to copy webhook URL to the clipboard."),
};
const WEBHOOK_SECRET_TARGET: ClipboardTarget = {
  target: "webhook secret",
  unavailableMessage: msg("Clipboard API is unavailable while copying webhook secret."),
  failureMessage: msg("Failed to copy webhook secret to the clipboard."),
};

type RevealDispatch = (action: SquireSecretRevealAction) => void;

function useTriggerTimeFormat() {
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return {
    hour12: resolveHour12(timestampFormat),
    formatTime: (iso: string) => formatDayAwareTimestamp(iso, timestampFormat),
  };
}

/** Triggers as intent sentences. Never rendered for the Lead. */
export function SquireTriggersSection(props: {
  readonly environmentId: EnvironmentId;
  readonly squire: Pick<Squire, "id" | "name" | "role">;
}) {
  const { environmentId, squire } = props;
  const isLead = squire.role === "lead";
  const triggers = useEnvironmentQuery(
    isLead ? null : squireEnvironment.triggers({ environmentId, input: { squireId: squire.id } }),
  );
  const canCreate = useAtomValue(squireEnvironment.triggerCreate.permissionAtom(environmentId));
  // The secret exists only here, and only while its dialog is open.
  const [reveal, dispatchReveal] = useReducer(squireSecretRevealReducer, null);
  if (isLead) return null;
  const list = triggers.data?.triggers ?? null;
  return (
    <div className="flex flex-col gap-3">
      <SquireAutomationPausedNotice environmentId={environmentId} />
      {list === null ? (
        triggers.error !== null ? (
          <p className="text-xs text-muted-foreground">
            <T>Triggers could not be loaded.</T>
          </p>
        ) : (
          <Spinner />
        )
      ) : list.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>
            No triggers. Add a schedule to wake <Var name="name">{squire.name}</Var> without a
            thread event.
          </T>
        </p>
      ) : (
        <ul className="flex flex-col divide-y rounded-lg border">
          {list.map((trigger) => (
            <SquireTriggerRow
              key={trigger.id}
              environmentId={environmentId}
              trigger={trigger}
              onReveal={dispatchReveal}
            />
          ))}
        </ul>
      )}
      {list !== null && canCreate && squireCanAddTrigger(squire.role, list) ? (
        <SquireAddTrigger
          environmentId={environmentId}
          squireId={squire.id}
          onReveal={dispatchReveal}
        />
      ) : null}
      <SquireSecretDialog
        environmentId={environmentId}
        reveal={reveal}
        onClose={() => dispatchReveal({ type: "closed" })}
      />
    </div>
  );
}

/** The inactivity pause: every trigger and the sweep stopped until the user resumes them. */
export function SquireAutomationPausedNotice(props: { readonly environmentId: EnvironmentId }) {
  const { environmentId } = props;
  const state = useSquireEnvironmentState(environmentId);
  const canResume = useAtomValue(squireEnvironment.automationResume.permissionAtom(environmentId));
  const resume = useAtomCommand(squireEnvironment.automationResume);
  const [pending, setPending] = useState(false);
  const lead = state?.squires.find((entry) => entry.squire.role === "lead")?.squire ?? null;
  if (lead?.automationPausedAt == null) return null;
  const resumeAll = async () => {
    setPending(true);
    await resume({ environmentId, input: { requestId: randomUUID() } });
    setPending(false);
  };
  return (
    <Alert variant="warning">
      <AlertTitle>
        <T>Triggers and the sweep are paused</T>
      </AlertTitle>
      <AlertDescription>
        <T>
          Nobody acted in Squires for a while, so scheduled and webhook wakes stopped. Thread events
          still reach your Squires.
        </T>
      </AlertDescription>
      <AlertAction>
        <Button
          size="xs"
          variant="outline"
          disabled={!canResume || pending}
          onClick={() => void resumeAll()}
        >
          <T>Resume all</T>
        </Button>
      </AlertAction>
    </Alert>
  );
}

function SquireTriggerRow(props: {
  readonly environmentId: EnvironmentId;
  readonly trigger: SquireTrigger;
  readonly onReveal: RevealDispatch;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, trigger } = props;
  const { hour12, formatTime } = useTriggerTimeFormat();
  const canUpdate = useAtomValue(squireEnvironment.triggerUpdate.permissionAtom(environmentId));
  const canTest = useAtomValue(squireEnvironment.triggerTest.permissionAtom(environmentId));
  const update = useAtomCommand(squireEnvironment.triggerUpdate);
  const test = useAtomCommand(squireEnvironment.triggerTest);
  // Collapsed on every mount, a just-created webhook included.
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [runsOpen, setRunsOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const controls = squireTriggerControls(trigger, advancedOpen);
  const setStatus = async (status: "active" | "paused") => {
    setPending(true);
    await update({
      environmentId,
      input: { requestId: randomUUID(), triggerId: trigger.id, status },
    });
    setPending(false);
  };
  const testNow = async (samplePayload?: string) => {
    setPending(true);
    const result = await test({
      environmentId,
      input: {
        requestId: randomUUID(),
        triggerId: trigger.id,
        ...(samplePayload === undefined || samplePayload.trim() === "" ? {} : { samplePayload }),
      },
    });
    setPending(false);
    if (result._tag === "Success") setNotice(squireTriggerTestText(result.value, formatTime, m));
  };
  return (
    <li className="flex flex-col gap-2 px-3 py-2">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-sm">{squireTriggerSentence(trigger, m, hour12)}</p>
          <p className="text-xs text-muted-foreground">{trigger.instruction}</p>
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <Badge
              variant={
                trigger.status === "active"
                  ? "success"
                  : trigger.status === "paused"
                    ? "warning"
                    : "outline"
              }
            >
              {trigger.status === "active"
                ? gt("Active", { $context: "trigger status" })
                : trigger.status === "paused"
                  ? gt("Paused", { $context: "trigger status" })
                  : gt("Revoked", { $context: "trigger status" })}
            </Badge>
            {trigger.limitedUntil !== null && trigger.status !== "revoked" ? (
              <TriggerLimit key={trigger.limitedUntil} trigger={trigger} formatTime={formatTime} />
            ) : null}
            {notice !== null ? <span role="status">{notice}</span> : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {controls.includes("test") && trigger.kind === "schedule" ? (
            <Button
              size="xs"
              variant="outline"
              disabled={!canTest || pending}
              onClick={() => void testNow()}
            >
              <T>Test now</T>
            </Button>
          ) : null}
          {controls.includes("pause") || controls.includes("resume") ? (
            <Button
              size="xs"
              variant="ghost"
              disabled={!canUpdate || pending}
              onClick={() => void setStatus(controls.includes("pause") ? "paused" : "active")}
            >
              {controls.includes("pause") ? gt("Pause") : gt("Resume")}
            </Button>
          ) : null}
        </div>
      </div>
      <Collapsible open={runsOpen} onOpenChange={setRunsOpen}>
        <CollapsibleTrigger render={<Button size="xs" variant="ghost-muted" />}>
          <ChevronRightIcon className={runsOpen ? "rotate-90" : undefined} />
          <T>Recent runs</T>
        </CollapsibleTrigger>
        <CollapsiblePanel>
          {/* Mounted only while open, so the history is fetched only while it is read. */}
          {runsOpen ? (
            <SquireTriggerRuns
              environmentId={environmentId}
              trigger={trigger}
              formatTime={formatTime}
            />
          ) : null}
        </CollapsiblePanel>
      </Collapsible>
      {controls.includes("advanced") ? (
        <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
          <CollapsibleTrigger render={<Button size="xs" variant="ghost-muted" />}>
            <ChevronRightIcon className={advancedOpen ? "rotate-90" : undefined} />
            <T>Advanced: custom webhook</T>
          </CollapsibleTrigger>
          <CollapsiblePanel>
            {advancedOpen ? (
              <SquireWebhookAdvanced
                environmentId={environmentId}
                trigger={trigger}
                pending={pending}
                canTest={canTest}
                onTest={(sample) => void testNow(sample)}
                onReveal={props.onReveal}
              />
            ) : null}
          </CollapsiblePanel>
        </Collapsible>
      ) : null}
    </li>
  );
}

function TriggerLimit(props: {
  readonly trigger: SquireTrigger;
  readonly formatTime: (iso: string) => string;
}) {
  const m = useMessages();
  // The server clears an expired limit on the next list; this only hides one that lapsed since.
  const [nowMs] = useState(() => Date.now());
  const text = squireTriggerLimitText(props.trigger, nowMs, props.formatTime, m);
  return text === null ? null : <Badge variant="warning">{text}</Badge>;
}

function SquireTriggerRuns(props: {
  readonly environmentId: EnvironmentId;
  readonly trigger: SquireTrigger;
  readonly formatTime: (iso: string) => string;
}) {
  const m = useMessages();
  const runs = useEnvironmentQuery(
    squireEnvironment.triggerRuns({
      environmentId: props.environmentId,
      input: { triggerId: props.trigger.id },
    }),
  );
  if (runs.data === null) {
    return runs.error !== null ? (
      <p className="px-2 py-1 text-xs text-muted-foreground">
        <T>Runs could not be loaded.</T>
      </p>
    ) : (
      <Spinner />
    );
  }
  if (runs.data.runs.length === 0) {
    return (
      <p className="px-2 py-1 text-xs text-muted-foreground">
        <T>No runs yet.</T>
      </p>
    );
  }
  return (
    <ol className="flex flex-col gap-0.5 px-2 py-1 text-xs text-muted-foreground tabular-nums">
      {runs.data.runs.map((run) => (
        <li key={`${run.at}:${run.origin}:${run.outcome}`}>
          {squireTriggerRunLabel(run, props.formatTime, m)}
        </li>
      ))}
    </ol>
  );
}

function SquireWebhookAdvanced(props: {
  readonly environmentId: EnvironmentId;
  readonly trigger: SquireTrigger;
  readonly pending: boolean;
  readonly canTest: boolean;
  readonly onTest: (samplePayload: string) => void;
  readonly onReveal: RevealDispatch;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId, trigger } = props;
  const httpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const { copyToClipboard, isCopied } = useCopyToClipboard({ target: WEBHOOK_URL_TARGET });
  const canRotate = useAtomValue(squireEnvironment.triggerRotate.permissionAtom(environmentId));
  const canRevoke = useAtomValue(squireEnvironment.triggerRevoke.permissionAtom(environmentId));
  const rotate = useAtomCommand(squireEnvironment.triggerRotate);
  const revoke = useAtomCommand(squireEnvironment.triggerRevoke);
  const [sample, setSample] = useState("");
  const [busy, setBusy] = useState(false);
  const address = webhookAddress(
    { path: squireWebhookPath(trigger.id), url: null, hasSecret: true },
    httpBaseUrl,
    m,
  );
  const confirm = async (message: string) =>
    (await requestConfirmDialog(message, { variant: "destructive" })) ??
    window.confirm(message.replace("\n", " "));
  const rotateSecret = async () => {
    if (
      !(await confirm(
        `${gt("Rotate this webhook's secret?")}\n${gt("The current secret stops working.")}`,
      ))
    ) {
      return;
    }
    setBusy(true);
    const result = await rotate({
      environmentId,
      input: { requestId: randomUUID(), triggerId: trigger.id },
    });
    setBusy(false);
    if (result._tag === "Success") {
      props.onReveal({
        type: "rotated",
        trigger: result.value.trigger,
        webhook: result.value.webhook,
      });
    }
  };
  const revokeTrigger = async () => {
    if (
      !(await confirm(
        `${gt("Revoke this webhook?")}\n${gt("Its URL stops accepting requests for good.")}`,
      ))
    ) {
      return;
    }
    setBusy(true);
    await revoke({ environmentId, input: { requestId: randomUUID(), triggerId: trigger.id } });
    setBusy(false);
  };
  return (
    <div className="mt-1 flex flex-col gap-2 rounded-lg border p-2">
      <div className="flex items-center gap-2">
        <Input
          readOnly
          size="sm"
          aria-label={gt("Webhook URL")}
          value={address.address}
          onFocus={(event) => event.currentTarget.select()}
        />
        <Button
          size="xs"
          variant="outline"
          disabled={!address.copyable}
          onClick={() => copyToClipboard(address.address, undefined)}
        >
          <CopyIcon />
          {isCopied ? gt("Copied") : gt("Copy", { $context: "verb, copies text to the clipboard" })}
        </Button>
      </div>
      {address.note !== null ? (
        <p className="text-xs text-muted-foreground">{address.note}</p>
      ) : null}
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          <T>
            Secret shown once when created. Send it as <code>Authorization: Bearer</code> or an{" "}
            <code>X-Hub-Signature-256</code> HMAC.
          </T>
        </p>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            size="xs"
            variant="outline"
            disabled={!canRotate || busy}
            onClick={() => void rotateSecret()}
          >
            <T context="verb, replaces the webhook secret">Rotate</T>
          </Button>
          <Button
            size="xs"
            variant="ghost-destructive"
            disabled={!canRevoke || busy}
            onClick={() => void revokeTrigger()}
          >
            <T>Revoke</T>
          </Button>
        </div>
      </div>
      <Textarea
        size="sm"
        aria-label={gt("Sample payload")}
        placeholder={gt("Paste a sample JSON body, or leave empty to reuse the last one received")}
        value={sample}
        onChange={(event) => setSample(event.target.value)}
      />
      <div className="flex justify-end">
        <Button
          size="xs"
          variant="outline"
          disabled={!props.canTest || props.pending}
          onClick={() => props.onTest(sample)}
        >
          <T>Test now</T>
        </Button>
      </div>
    </div>
  );
}

function SquireSecretDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly reveal: SquireSecretReveal | null;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { reveal } = props;
  const httpBaseUrl = useEnvironmentHttpBaseUrl(props.environmentId);
  const secretCopy = useCopyToClipboard({ target: WEBHOOK_SECRET_TARGET });
  const urlCopy = useCopyToClipboard({ target: WEBHOOK_URL_TARGET });
  const address =
    reveal === null
      ? null
      : webhookAddress({ path: reveal.webhook.path, url: null, hasSecret: true }, httpBaseUrl, m);
  return (
    <Dialog
      open={reveal !== null}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      {reveal !== null && address !== null ? (
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              {reveal.reason === "created" ? gt("Webhook secret") : gt("New webhook secret")}
            </DialogTitle>
            <DialogDescription>
              <T>
                Copy it now. It is shown once and cannot be read again; rotate it if you lose it.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-3">
              <p className="text-sm">{reveal.triggerName}</p>
              <div className="flex items-center gap-2">
                <Input
                  readOnly
                  size="sm"
                  aria-label={gt("Webhook secret")}
                  value={reveal.webhook.secret}
                  onFocus={(event) => event.currentTarget.select()}
                />
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => secretCopy.copyToClipboard(reveal.webhook.secret, undefined)}
                >
                  <CopyIcon />
                  {secretCopy.isCopied
                    ? gt("Copied")
                    : gt("Copy", { $context: "verb, copies text to the clipboard" })}
                </Button>
              </div>
              <div className="flex items-center gap-2">
                <Input
                  readOnly
                  size="sm"
                  aria-label={gt("Webhook URL")}
                  value={address.address}
                  onFocus={(event) => event.currentTarget.select()}
                />
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!address.copyable}
                  onClick={() => urlCopy.copyToClipboard(address.address, undefined)}
                >
                  <CopyIcon />
                  {urlCopy.isCopied
                    ? gt("Copied")
                    : gt("Copy", { $context: "verb, copies text to the clipboard" })}
                </Button>
              </div>
            </div>
          </DialogPanel>
          <DialogFooter>
            <DialogClose render={<Button size="sm" />}>
              <T>Done</T>
            </DialogClose>
          </DialogFooter>
        </DialogPopup>
      ) : null}
    </Dialog>
  );
}

function SquireAddTrigger(props: {
  readonly environmentId: EnvironmentId;
  readonly squireId: Squire["id"];
  readonly onReveal: RevealDispatch;
}) {
  const gt = useGT();
  const m = useMessages();
  const { environmentId } = props;
  const create = useAtomCommand(squireEnvironment.triggerCreate);
  const scheduleKindItems = SCHEDULE_KIND_ITEMS.map((item) => ({ ...item, label: m(item.label) }));
  const [open, setOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [draft, setDraft] = useState<SquireTriggerDraft>(EMPTY_SQUIRE_TRIGGER_DRAFT);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const edit = (patch: Partial<SquireTriggerDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setError(null);
  };
  const save = async () => {
    const built = squireTriggerDraftInput(draft, props.squireId, m);
    if ("error" in built) {
      setError(built.error);
      return;
    }
    setSaving(true);
    const result = await create({
      environmentId,
      input: { ...built.input, requestId: randomUUID() },
    });
    setSaving(false);
    if (result._tag !== "Success") return;
    props.onReveal({
      type: "created",
      trigger: result.value.trigger,
      webhook: result.value.webhook,
    });
    setDraft(EMPTY_SQUIRE_TRIGGER_DRAFT);
    setOpen(false);
    setAdvancedOpen(false);
  };
  const start = (kind: SquireTriggerDraft["kind"]) => {
    setDraft({ ...EMPTY_SQUIRE_TRIGGER_DRAFT, kind });
    setError(null);
    setOpen(true);
  };
  if (!open) {
    // A custom webhook needs a signed sender set up elsewhere, so it waits behind Advanced.
    return (
      <div className="flex flex-col items-start gap-1">
        <Button size="xs" variant="outline" onClick={() => start("schedule")}>
          <PlusIcon />
          <T>Add trigger</T>
        </Button>
        <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
          <CollapsibleTrigger render={<Button size="xs" variant="ghost-muted" />}>
            <ChevronRightIcon className={advancedOpen ? "rotate-90" : undefined} />
            <T>Advanced: custom webhook</T>
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <div className="flex flex-col items-start gap-2 px-2 py-1">
              <p className="text-xs text-muted-foreground">
                <T>Let another service wake this Squire with a signed HTTP request.</T>
              </p>
              <Button size="xs" variant="outline" onClick={() => start("webhook")}>
                <PlusIcon />
                <T>Add custom webhook</T>
              </Button>
            </div>
          </CollapsiblePanel>
        </Collapsible>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3 rounded-lg border p-3">
      {draft.kind === "webhook" ? (
        <div className="flex flex-col gap-1.5">
          <Label size="sm">
            <T context="label, when a webhook fires">When</T>
          </Label>
          <Input
            size="sm"
            aria-label={gt("When this webhook fires")}
            placeholder={gt("When Sentry reports a new error in billing-service")}
            value={draft.name}
            onChange={(event) => edit({ name: event.target.value })}
          />
        </div>
      ) : (
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex flex-col gap-1.5">
            <Label size="sm">
              <T context="label, when it runs">Runs</T>
            </Label>
            <Select
              value={draft.scheduleKind}
              items={scheduleKindItems}
              onValueChange={(value) => {
                if (value === "interval" || value === "daily") edit({ scheduleKind: value });
              }}
            >
              <SelectTrigger size="sm">
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                {scheduleKindItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          {draft.scheduleKind === "interval" ? (
            <div className="flex flex-col gap-1.5">
              <Label size="sm">
                <T>Hours</T>
              </Label>
              <NumberField
                value={draft.hours}
                min={1}
                max={168}
                size="sm"
                className="w-24"
                onValueChange={(value) => edit({ hours: value ?? 1 })}
              >
                <NumberFieldGroup>
                  <NumberFieldInput aria-label={gt("Hours between runs")} />
                </NumberFieldGroup>
              </NumberField>
            </div>
          ) : (
            <>
              <div className="flex flex-col gap-1.5">
                <Label size="sm">
                  <T>Time</T>
                </Label>
                <Input
                  size="sm"
                  type="time"
                  aria-label={gt("Time of day")}
                  value={draft.time}
                  onChange={(event) => edit({ time: event.target.value })}
                />
              </div>
              <Label variant="checkbox" size="sm">
                <Checkbox
                  checked={draft.weekdaysOnly}
                  onCheckedChange={(checked) => edit({ weekdaysOnly: checked === true })}
                />
                <T>Weekdays only</T>
              </Label>
            </>
          )}
        </div>
      )}
      <div className="flex flex-col gap-1.5">
        <Label size="sm">
          <T>Instruction</T>
        </Label>
        <Textarea
          size="sm"
          aria-label={gt("Instruction")}
          placeholder={gt("Check the release threads for PRs waiting on review")}
          value={draft.instruction}
          onChange={(event) => edit({ instruction: event.target.value })}
        />
      </div>
      {error !== null ? <p className="text-xs text-destructive-foreground">{error}</p> : null}
      <div className="flex justify-end gap-2">
        <Button
          size="xs"
          variant="ghost"
          onClick={() => {
            setOpen(false);
            setDraft(EMPTY_SQUIRE_TRIGGER_DRAFT);
          }}
        >
          <T>Cancel</T>
        </Button>
        <Button size="xs" disabled={saving} onClick={() => void save()}>
          {draft.kind === "webhook" ? gt("Add webhook") : gt("Add trigger")}
        </Button>
      </div>
    </div>
  );
}
