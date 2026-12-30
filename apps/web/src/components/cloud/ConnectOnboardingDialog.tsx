import { useAuth } from "@clerk/react";
import { useAtomValue } from "@effect/atom-react";
import { managedCapabilityDenial } from "@lecturn/client-runtime/contract-labels";
import {
  AuthAccessWriteScope,
  AuthRelayReadScope,
  AuthRelayWriteScope,
  type AuthSessionState,
} from "@lecturn/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { msg, T, useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import {
  CONNECT_ONBOARDING_OPT_OUT_STORAGE_KEY,
  ConnectOnboardingOptOutSchema,
  EMPTY_CONNECT_ONBOARDING_OPT_OUT_STATE,
  pendingOnboardingRequests,
  type ConnectOnboardingRequest,
} from "~/cloud/connectOnboarding";
import {
  turnOnConnectDeviceApproval,
  useHostHoldsConnectDevices,
} from "~/cloud/connectDeviceApproval";
import { hasCloudPublicConfig } from "~/cloud/publicConfig";
import { useAccountEmailWhenSeveral } from "~/cloud/useAccountEmailWhenSeveral";
import { useCloudLinkController } from "~/cloud/useCloudLinkController";
import { knownConnectAccountsAtom, newlyKnownAccounts } from "~/cloud/knownAccounts";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useUpdatePrimarySettings } from "~/hooks/useSettings";
import { isHostedStaticApp } from "~/hostedPairing";
import {
  useEnvironments,
  usePrimaryEnvironment,
  usePrimaryEnvironmentId,
} from "~/state/environments";
import { usePrimaryManagedPolicy } from "~/state/managedPolicy";
import { environmentSession, readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { useConnectAccountPicker } from "../clerk/ConnectAccountPicker";
import { ConnectSubscriptionGate } from "./ConnectSubscriptionGate";
import { useLecturnConnectAccountPage } from "../clerk/LecturnConnectAccountPage";
import { CloudEnvironmentConnectRows } from "./CloudEnvironmentConnectList";
import { connectDeviceApprovalDescription } from "./connectDeviceApprovalText";
import { TunnelLimitAlert } from "./TunnelUsage";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Dialog } from "../ui/dialog";
import { TeamSelector } from "./TeamSelector";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { WizardSteps, WizardPopup, WizardHeader, WizardPanel, WizardFooter } from "../ui/wizard";

export function ConnectOnboardingDialog() {
  if (!hasCloudPublicConfig()) return null;

  return <ConfiguredConnectOnboardingDialog />;
}

type OnboardingStep = "publish" | "devices";

const EMPTY_SESSION_STATE_ATOM = Atom.make(AsyncResult.initial<AuthSessionState>());

function ConfiguredConnectOnboardingDialog() {
  // Pending Clerk sessions must not look signed out or activation would look like a new sign-in.
  const { isLoaded, isSignedIn, userId } = useAuth({ treatPendingAsSignedOut: false });
  const gt = useGT();
  const m = useMessages();
  const [optOutState, setOptOutState] = useLocalStorage(
    CONNECT_ONBOARDING_OPT_OUT_STORAGE_KEY,
    EMPTY_CONNECT_ONBOARDING_OPT_OUT_STATE,
    ConnectOnboardingOptOutSchema,
  );

  const { environments, isReady: environmentsReady } = useEnvironments();
  // The empty hosted home already adds account computers after sign-in.
  const homeScreenAddsComputers =
    isHostedStaticApp() && environmentsReady && environments.length === 0;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const primarySessionState = useAtomValue(
    primaryEnvironmentId === null
      ? EMPTY_SESSION_STATE_ATOM
      : environmentSession.sessionStateAtom(primaryEnvironmentId),
  );
  const canReadRelay = useEnvironmentScope(primaryEnvironmentId, AuthRelayReadScope);
  const canWriteRelay = useEnvironmentScope(primaryEnvironmentId, AuthRelayWriteScope);
  // A policy that turns Connect off leaves nothing to publish; reaching other devices still works.
  const connectAllowed =
    managedCapabilityDenial(usePrimaryManagedPolicy(), "connect") === undefined;
  const canManageRelay = canReadRelay && canWriteRelay && connectAllowed;
  const canWriteAccess = useEnvironmentScope(primaryEnvironmentId, AuthAccessWriteScope);
  const deviceApprovalRequired =
    usePrimaryEnvironment()?.serverConfig?.settings.requireConnectDeviceApproval === true;
  const updatePrimarySettings = useUpdatePrimarySettings();
  const sessionScopesKnown =
    primaryEnvironmentId === null ? environmentsReady : primarySessionState._tag !== "Initial";

  const [openForAccount, setOpenForAccount] = useState<string | null>(null);
  const hostHoldsDevices = useHostHoldsConnectDevices(
    openForAccount === null ? null : primaryEnvironmentId,
  );
  const canRequireDeviceApproval = canWriteAccess && hostHoldsDevices;
  // The wizard opens for a new account, which stays the default over the open thread's owner.
  // The dialog stays mounted, so a choice made in it ends when it closes or opens for another.
  const account = useConnectAccountPicker("publish", {
    label: gt("Publish as"),
    preferredAccountId: openForAccount,
    open: openForAccount !== null,
  });
  const controller = useCloudLinkController(primaryEnvironmentId, {
    accountId: account.accountId,
    onSelectAccount: account.select,
  });
  const accountPage = useLecturnConnectAccountPage();
  const showPublishStep = canManageRelay && controller.linkState.target !== null;
  const steps: ReadonlyArray<OnboardingStep> = showPublishStep
    ? ["publish", "devices"]
    : ["devices"];

  const [requests, setRequests] = useState<ReadonlyArray<ConnectOnboardingRequest>>([]);
  const [step, setStep] = useState<OnboardingStep>("devices");
  const [exposeEnvironment, setExposeEnvironment] = useState(true);
  const [publishAgentActivity, setPublishAgentActivity] = useState(true);
  const [requireDeviceApproval, setRequireDeviceApproval] = useState(false);
  const [dontShowAgain, setDontShowAgain] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const [prefilledFromLinkState, setPrefilledFromLinkState] = useState(false);
  const knownAccounts = useAtomValue(knownConnectAccountsAtom);
  const namedAccount = useAccountEmailWhenSeveral(account.visible ? account.accountId : userId);
  const observedKnownAccountsRef = useRef(knownAccounts);

  if (step === "publish" && sessionScopesKnown && !showPublishStep && !isApplying) {
    setStep("devices");
  }

  const optOutAccounts = optOutState.optOutAccounts;

  // Only an account new to this client requests the wizard (it has no devices); switches,
  // re-sign-ins and cold-load restores do not. Requests queue so accounts added together
  // each get a turn; one that never becomes active lapses instead of opening later.
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- queues onboarding requests for accounts newly added to the known-accounts store, stamped with the current time
  useEffect(() => {
    const previous = observedKnownAccountsRef.current;
    observedKnownAccountsRef.current = knownAccounts;
    setRequests((current) => {
      const next = pendingOnboardingRequests({
        requests: current,
        added: newlyKnownAccounts(previous, knownAccounts),
        knownAccountIds: knownAccounts.accountIds,
        optOutAccounts,
        now: Date.now(),
      });
      return next.length === current.length && next.every((entry, i) => entry === current[i])
        ? current
        : next;
    });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- userId only re-runs it, so a switch drops lapsed requests
  }, [knownAccounts, optOutAccounts, userId]);

  if (openForAccount !== null && (!isSignedIn || userId !== openForAccount)) {
    setOpenForAccount(null);
  }
  if (requests.length > 0 && isLoaded && !isSignedIn) {
    setRequests([]);
  }

  // Wait for the publish target before opening; otherwise the wizard can freeze on devices before publish
  // becomes available.
  const publishStepDecided = !canManageRelay || controller.linkState.target !== null;

  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- opens the wizard for a queued request once Clerk, session scopes and the publish target are ready, reading the clock to lapse old requests
  useEffect(() => {
    if (openForAccount !== null || !isLoaded) return;
    // The wizard acts on the active account, which Clerk makes the new one.
    const request = pendingOnboardingRequests({
      requests,
      added: [],
      knownAccountIds: knownAccounts.accountIds,
      optOutAccounts,
      now: Date.now(),
    }).find((entry) => entry.accountId === userId);
    if (request === undefined) return;
    if (!homeScreenAddsComputers && (!sessionScopesKnown || !publishStepDecided)) return;
    // oxlint-disable-next-line react/set-state-in-effect -- A request lapses after a while, so whether it still opens the wizard depends on the current time, which render must not read.
    setRequests((current) => current.filter((entry) => entry !== request));
    // The empty hosted home adds this account's computers itself.
    if (homeScreenAddsComputers) return;
    setPrefilledFromLinkState(false);
    setExposeEnvironment(true);
    setPublishAgentActivity(true);
    setRequireDeviceApproval(false);
    setDontShowAgain(false);
    setStep(canManageRelay && controller.linkState.target !== null ? "publish" : "devices");
    setOpenForAccount(request.accountId);
  }, [
    canManageRelay,
    controller.linkState.target,
    homeScreenAddsComputers,
    isLoaded,
    knownAccounts.accountIds,
    openForAccount,
    optOutAccounts,
    publishStepDecided,
    requests,
    sessionScopesKnown,
    userId,
  ]);

  const linkStateData = controller.linkState.data;
  if (openForAccount !== null && !prefilledFromLinkState && linkStateData !== null) {
    setPrefilledFromLinkState(true);
    if (
      linkStateData.linked &&
      linkStateData.linkRevoked !== true &&
      linkStateData.cloudUserId === openForAccount
    ) {
      setExposeEnvironment(linkStateData.managedTunnelActive ?? linkStateData.linked);
      setPublishAgentActivity(linkStateData.publishAgentActivity);
    }
  }

  const complete = () => {
    if (isApplying) return;
    const account = openForAccount;
    setOpenForAccount(null);
    if (account !== null && dontShowAgain) {
      setOptOutState((state) =>
        state.optOutAccounts.includes(account)
          ? state
          : { optOutAccounts: [...state.optOutAccounts, account] },
      );
    }
  };

  const applyPublishSelection = async () => {
    if (isApplying) return;
    // Onboarding only turns approval on; turning it off stays in Settings. Publishing waits
    // for the save, so a failed save cannot leave the machine reachable without approval.
    if (requireDeviceApproval && !deviceApprovalRequired) {
      setIsApplying(true);
      const saved = await turnOnConnectDeviceApproval(updatePrimarySettings);
      setIsApplying(false);
      if (!saved) return;
    }
    if (
      primaryEnvironmentId === null ||
      !readEnvironmentScope(primaryEnvironmentId, AuthRelayReadScope) ||
      !readEnvironmentScope(primaryEnvironmentId, AuthRelayWriteScope)
    ) {
      setStep("devices");
      return;
    }
    if (linkStateData === null || controller.linkState.error !== null) return;
    // Onboarding only enables links; both toggles off must preserve existing links.
    if (!exposeEnvironment && !publishAgentActivity) {
      setStep("devices");
      return;
    }
    setIsApplying(true);
    const ok = await controller.reconcileCloudState({
      managedTunnel: exposeEnvironment,
      publish: publishAgentActivity,
    });
    setIsApplying(false);
    if (!ok) return;
    toastManager.add({
      type: "success",
      title: gt("Lecturn Connect enabled"),
      description: namedAccount
        ? exposeEnvironment
          ? gt(
              "This environment is available to {account}'s other devices through Lecturn Connect.",
              { account: namedAccount },
            )
          : gt("This environment publishes agent activity to {account}'s mobile clients.", {
              account: namedAccount,
            })
        : exposeEnvironment
          ? gt("This environment is available to your other devices through Lecturn Connect.")
          : gt("This environment publishes agent activity to your mobile clients."),
    });
    setStep("devices");
  };

  const openAccountPage = accountPage.open;
  // The account page is a Clerk modal, so close this dialog before it opens.
  const leaveForAccountPage = openAccountPage
    ? () => {
        complete();
        openAccountPage();
      }
    : null;

  return (
    <Dialog
      open={openForAccount !== null}
      onOpenChange={(open) => {
        if (!open && !isApplying) complete();
      }}
    >
      <WizardPopup>
        <WizardHeader
          title={gt("Set up Lecturn Connect")}
          description={
            namedAccount
              ? gt(
                  "Publish this environment under {account} and connect that account's other devices. Managed Connect requires an active subscription, trial, or complimentary access. Local and direct connections remain free.",
                  { account: namedAccount },
                )
              : gt(
                  "Publish this environment and connect your other devices. Managed Connect requires an active subscription, trial, or complimentary access. Local and direct connections remain free.",
                )
          }
        >
          {step === "publish" ? account.picker : null}
          <TeamSelector accountId={account.accountId} />
          {steps.length > 1 ? (
            <WizardSteps
              steps={steps.map((id) => m(STEP_LABELS[id]))}
              currentStep={steps.indexOf(step)}
              isStepDisabled={() => isApplying}
              onStepChange={(index) => {
                const next = steps[index];
                if (
                  next === "publish" &&
                  (primaryEnvironmentId === null ||
                    !readEnvironmentScope(primaryEnvironmentId, AuthRelayReadScope) ||
                    !readEnvironmentScope(primaryEnvironmentId, AuthRelayWriteScope))
                )
                  return;
                if (next) setStep(next);
              }}
            />
          ) : null}
        </WizardHeader>
        <WizardPanel>
          {step === "publish" ? (
            <>
              <PublishStep
                exposeEnvironment={exposeEnvironment}
                publishAgentActivity={publishAgentActivity}
                requireDeviceApproval={
                  canRequireDeviceApproval ? requireDeviceApproval || deviceApprovalRequired : null
                }
                requireDeviceApprovalLocked={deviceApprovalRequired}
                accountEmail={namedAccount}
                onRequireDeviceApprovalChange={setRequireDeviceApproval}
                disabled={isApplying || !canManageRelay || linkStateData === null}
                operationError={
                  controller.operationError ??
                  controller.accountMismatchMessage ??
                  controller.linkState.error
                }
                tunnelLimit={controller.tunnelLimit}
                onOpenAccountPage={account.accountId === userId ? leaveForAccountPage : null}
                onExposeEnvironmentChange={(enabled) => {
                  if (
                    primaryEnvironmentId !== null &&
                    readEnvironmentScope(primaryEnvironmentId, AuthRelayReadScope) &&
                    readEnvironmentScope(primaryEnvironmentId, AuthRelayWriteScope)
                  )
                    setExposeEnvironment(enabled);
                }}
                onPublishAgentActivityChange={(enabled) => {
                  if (
                    primaryEnvironmentId !== null &&
                    readEnvironmentScope(primaryEnvironmentId, AuthRelayReadScope) &&
                    readEnvironmentScope(primaryEnvironmentId, AuthRelayWriteScope)
                  )
                    setPublishAgentActivity(enabled);
                }}
              />
              {controller.subscriptionRequired ? (
                <ConnectSubscriptionGate
                  accountId={account.accountId}
                  onRefresh={controller.checkSubscription}
                />
              ) : null}
            </>
          ) : (
            <DevicesStep />
          )}
        </WizardPanel>
        <WizardFooter
          leading={
            <label className="flex cursor-pointer items-center gap-2 self-start text-xs text-muted-foreground sm:self-center">
              <Checkbox
                checked={dontShowAgain}
                onCheckedChange={(checked) => setDontShowAgain(checked === true)}
              />
              <T>Don&apos;t show this again</T>
            </label>
          }
        >
          {step === "publish" ? (
            <>
              <Button variant="ghost" disabled={isApplying} onClick={() => setStep("devices")}>
                <T>Not now</T>
              </Button>
              <Button
                disabled={isApplying || !canManageRelay || linkStateData === null}
                onClick={() => void applyPublishSelection()}
              >
                {isApplying
                  ? gt("Checking and enabling…")
                  : controller.subscriptionRequired
                    ? gt("Refresh and continue")
                    : gt("Continue")}
              </Button>
            </>
          ) : (
            <Button disabled={isApplying} onClick={complete}>
              <T>Done</T>
            </Button>
          )}
        </WizardFooter>
      </WizardPopup>
      {/* Base UI renders Root children while closed, so this keeps the account page mounted. */}
      {accountPage.portals}
    </Dialog>
  );
}

const STEP_LABELS: Record<OnboardingStep, string> = {
  publish: msg("Publish"),
  devices: msg("Connect devices"),
};

function PublishStep({
  exposeEnvironment,
  publishAgentActivity,
  requireDeviceApproval,
  requireDeviceApprovalLocked,
  accountEmail,
  onRequireDeviceApprovalChange,
  disabled,
  operationError,
  tunnelLimit,
  onOpenAccountPage,
  onExposeEnvironmentChange,
  onPublishAgentActivityChange,
}: {
  readonly exposeEnvironment: boolean;
  readonly publishAgentActivity: boolean;
  /** Null when this session or host cannot change who may connect. */
  readonly requireDeviceApproval: boolean | null;
  readonly requireDeviceApprovalLocked: boolean;
  readonly accountEmail: string | null;
  readonly onRequireDeviceApprovalChange: (enabled: boolean) => void;
  readonly disabled: boolean;
  readonly operationError: string | null;
  readonly tunnelLimit: number | null;
  readonly onOpenAccountPage: (() => void) | null;
  readonly onExposeEnvironmentChange: (enabled: boolean) => void;
  readonly onPublishAgentActivityChange: (enabled: boolean) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <div className="space-y-3">
      <div className="rounded-lg border">
        <OnboardingToggleRow
          title={gt("Publish this environment")}
          description={gt(
            "Make this environment available to your other devices through Lecturn Connect.",
          )}
          checked={exposeEnvironment}
          disabled={disabled}
          onCheckedChange={onExposeEnvironmentChange}
        />
        <OnboardingToggleRow
          title={gt("Publish agent activity")}
          description={gt(
            "Send activity from this environment to your mobile clients for push notifications and Live Activities.",
          )}
          checked={publishAgentActivity}
          disabled={disabled}
          onCheckedChange={onPublishAgentActivityChange}
        />
        {requireDeviceApproval !== null ? (
          <OnboardingToggleRow
            title={gt("Require approval for new devices")}
            description={connectDeviceApprovalDescription(accountEmail, m)}
            checked={requireDeviceApproval}
            disabled={disabled || requireDeviceApprovalLocked}
            onCheckedChange={onRequireDeviceApprovalChange}
          />
        ) : null}
      </div>
      {operationError ? <p className="text-xs text-destructive">{operationError}</p> : null}
      {tunnelLimit !== null ? (
        <OnboardingTunnelLimitAlert onOpenAccountPage={onOpenAccountPage} />
      ) : null}
    </div>
  );
}

function OnboardingTunnelLimitAlert({
  onOpenAccountPage,
}: {
  readonly onOpenAccountPage: (() => void) | null;
}) {
  return <TunnelLimitAlert onManageTunnels={onOpenAccountPage} />;
}

function OnboardingToggleRow({
  title,
  description,
  checked,
  disabled,
  onCheckedChange,
}: {
  readonly title: string;
  readonly description: string;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onCheckedChange: (enabled: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4 border-t border-border/60 px-4 py-3 first:border-t-0">
      <div className="min-w-0">
        <p className="text-sm font-medium">{title}</p>
        <p className="mt-1 text-xs text-muted-foreground">{description}</p>
      </div>
      <Switch
        aria-label={title}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
      />
    </div>
  );
}

function DevicesStep() {
  const { environments } = useEnvironments();
  const primaryEnvironment = usePrimaryEnvironment();
  const savedEnvironments = environments.filter(
    (environment) => environment.entry.target._tag !== "PrimaryConnectionTarget",
  );

  return (
    <div className="overflow-hidden rounded-lg border">
      <CloudEnvironmentConnectRows
        primaryEnvironmentId={primaryEnvironment?.environmentId ?? null}
        savedEnvironments={savedEnvironments}
        showSavedEnvironments
        empty={
          <p className="px-4 py-6 text-center text-sm text-muted-foreground">
            <T>
              No other environments are published to your account yet. Publish one from another
              device and it will show up here.
            </T>
          </p>
        }
      />
    </div>
  );
}
