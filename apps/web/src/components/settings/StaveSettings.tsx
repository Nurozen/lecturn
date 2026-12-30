import { T, useGT, useMessages } from "gt-react";
import { useSettingsAccountGlass } from "./useSettingsAccountGlass";
import { StaveCompatibilityNotice, StaveMemoryProviderSupport } from "../stave/StaveCompatibility";
import { staveUnsupportedOperation } from "../stave/staveCompatibility.logic";
import { StaveLifecycleSettings } from "./StaveLifecycleSettings";
import { StavePendingCleanups } from "./StavePendingCleanups";
import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  DEFAULT_UNIFIED_SETTINGS,
  type EnvironmentId,
} from "@lecturn/contracts";
import { RefreshCwIcon } from "lucide-react";

import { useEffect, useState } from "react";
import { staveOperations } from "../../state/staveOperations";
import { useAtomCommand } from "../../state/use-atom-command";
import { StaveOperationProgress } from "../stave/StaveOperationProgress";
import {
  updateClientSettings,
  useClientSettings,
  usePrimarySettings,
  useUpdatePrimarySettings,
} from "../../hooks/useSettings";
import { cn, randomUUID } from "../../lib/utils";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { primaryServerConfigAtom } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useStaveStatus, staveStatus } from "../../state/stave";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { Button } from "../ui/button";
import { DraftInput } from "../ui/draft-input";
import { Switch } from "../ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { summarizeStaveStatus } from "./StaveSettings.logic";

/**
 * Stave block of Settings → General. Only server builds that advertise
 * `capabilities.stave` render it, so an older server never shows rows whose
 * settings it would ignore.
 */
export function StaveSettingsSection() {
  const primaryServerConfig = useAtomValue(primaryServerConfigAtom);
  const environmentId = usePrimaryEnvironmentId();
  const glass = useSettingsAccountGlass(environmentId);
  if (primaryServerConfig?.environment.capabilities.stave === undefined) return null;
  return (
    <SettingsSection
      {...glass}
      id="stave"
      title="Stave"
      className="lecturn-account-surface lecturn-project-settings"
    >
      <StaveEnabledSetting />
      <StaveLifecycleSettings />
      <StaveStatusRow />
      <StaveBinaryPathSetting />
      <StaveConfigPathSetting />
      <StaveSagaNestingSetting />
      <StavePendingCleanups />
    </SettingsSection>
  );
}

function StaveEnabledSetting() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = usePrimarySettings();
  const updateSettings = useUpdatePrimarySettings();

  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("stave-enabled")}
      description={gt(
        "Create and manage Stave spaces from Lecturn. Spaces group repo worktrees and memories under one project.",
      )}
      resetAction={
        settings.stave.enabled !== DEFAULT_UNIFIED_SETTINGS.stave.enabled ? (
          <SettingResetButton
            ariaLabel={gt("Reset Stave to default")}
            onClick={() =>
              updateSettings({ stave: { enabled: DEFAULT_UNIFIED_SETTINGS.stave.enabled } })
            }
          />
        ) : null
      }
      control={
        <Switch
          data-lecturn-hover
          checked={settings.stave.enabled}
          onCheckedChange={(checked) => updateSettings({ stave: { enabled: Boolean(checked) } })}
          aria-label={gt("Enable Stave")}
        />
      }
    />
  );
}

function StaveStatusRow() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const environmentId = usePrimaryEnvironmentId();
  const status = useStaveStatus(environmentId);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const summary = summarizeStaveStatus(
    { status: status.data, error: status.error, isPending: status.isPending },
    useMessages(),
  );
  const settings = usePrimarySettings();
  const run = useAtomCommand(staveOperations.run, { reportFailure: false });
  const [setupId, setSetupId] = useState(randomUUID);
  const [setupStarted, setSetupStarted] = useState(false);
  const [setupEnvironmentId, setSetupEnvironmentId] = useState<EnvironmentId | null>(null);
  const operation = useAtomValue(staveOperations.stateAtom(setupId));
  const setupBusy =
    setupStarted &&
    (operation.status === "idle" ||
      operation.status === "running" ||
      operation.status === "disconnected");
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- refreshes the Stave status atom in the registry once the streamed setup operation finishes
  useEffect(() => {
    if (operation.status === "finished" && setupEnvironmentId !== null) {
      appAtomRegistry.refresh(staveStatus({ environmentId: setupEnvironmentId, input: {} }));
    }
  }, [operation.status, setupEnvironmentId]);

  return (
    <SettingsRow
      {...searchableSetting("stave-status")}
      description={gt("The Stave binary and config the server would use.")}
      status={
        summary.detail ? (
          <span className={cn("break-all", summary.detailIsPath && "font-mono")}>
            {summary.detail}
          </span>
        ) : undefined
      }
      control={
        <>
          <span className="text-xs text-muted-foreground">{summary.text}</span>
          {summary.needsSetup ? (
            <Button
              size="sm"
              variant="outline"
              disabled={
                !canOperate ||
                !settings.stave.enabled ||
                setupBusy ||
                environmentId === null ||
                staveUnsupportedOperation(status.data, "setup") !== null
              }
              title={!settings.stave.enabled ? gt("Enable Stave before setting it up.") : undefined}
              onClick={() => {
                if (environmentId === null) return;
                const operationId = randomUUID();
                setSetupId(operationId);
                setSetupEnvironmentId(environmentId);
                setSetupStarted(true);
                void run({
                  environmentId,
                  operationId,
                  operation: { kind: "setup", force: false },
                });
              }}
            >
              <T>Set up</T>
            </Button>
          ) : null}
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost-muted"
                  disabled={status.isPending}
                  onClick={status.refresh}
                  aria-label={gt("Refresh Stave status")}
                >
                  <RefreshCwIcon className={cn(status.isPending && "animate-spin")} />
                </Button>
              }
            />
            <TooltipPopup side="top">
              <T>Refresh Stave status</T>
            </TooltipPopup>
          </Tooltip>
        </>
      }
    >
      <div className="space-y-3 pb-3">
        <StaveCompatibilityNotice status={status.data} />
        {status.data?.memoryWiringProviders ? (
          <StaveMemoryProviderSupport providers={status.data.memoryWiringProviders} />
        ) : null}
      </div>
      {setupStarted && setupEnvironmentId !== null ? (
        <div className="pb-3">
          <StaveOperationProgress environmentId={setupEnvironmentId} operationId={setupId} />
        </div>
      ) : null}
    </SettingsRow>
  );
}

function StaveBinaryPathSetting() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = usePrimarySettings();
  const updateSettings = useUpdatePrimarySettings();

  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("stave-binary-path")}
      description={gt(
        "Leave empty to auto-detect. Resolution order: this path, then LECTURN_STAVE_PATH, then the desktop bundle, then the binary bundled with the server, then `stave` on PATH.",
      )}
      resetAction={
        settings.stave.binaryPath !== DEFAULT_UNIFIED_SETTINGS.stave.binaryPath ? (
          <SettingResetButton
            ariaLabel={gt("Reset Stave binary path to default")}
            onClick={() =>
              updateSettings({ stave: { binaryPath: DEFAULT_UNIFIED_SETTINGS.stave.binaryPath } })
            }
          />
        ) : null
      }
      control={
        <DraftInput
          size="sm"
          className="w-full sm:w-72"
          value={settings.stave.binaryPath}
          onCommit={(next) => updateSettings({ stave: { binaryPath: next } })}
          placeholder={gt("Auto-detect")}
          spellCheck={false}
          aria-label={gt("Stave binary path")}
        />
      }
    />
  );
}

function StaveConfigPathSetting() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = usePrimarySettings();
  const updateSettings = useUpdatePrimarySettings();

  return (
    <SettingsRow
      serverScoped
      {...searchableSetting("stave-config-path")}
      description={gt("Leave empty to use Stave's default, ~/.config/stave/config.yaml.")}
      resetAction={
        settings.stave.configPath !== DEFAULT_UNIFIED_SETTINGS.stave.configPath ? (
          <SettingResetButton
            ariaLabel={gt("Reset Stave config path to default")}
            onClick={() =>
              updateSettings({ stave: { configPath: DEFAULT_UNIFIED_SETTINGS.stave.configPath } })
            }
          />
        ) : null
      }
      control={
        <DraftInput
          size="sm"
          className="w-full sm:w-72"
          value={settings.stave.configPath}
          onCommit={(next) => updateSettings({ stave: { configPath: next } })}
          placeholder="~/.config/stave/config.yaml"
          spellCheck={false}
          aria-label={gt("Stave config path")}
        />
      }
    />
  );
}

function StaveSagaNestingSetting() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const enabled = useClientSettings((settings) => settings.sidebarNestSagas);
  return (
    <SettingsRow
      {...searchableSetting("stave-nest-sagas")}
      description={gt(
        "Group member projects under their saga in dependency order in this client's sidebars.",
      )}
      control={
        <Switch
          data-lecturn-hover
          checked={enabled}
          onCheckedChange={(checked) => updateClientSettings({ sidebarNestSagas: checked })}
          aria-label={gt("Nest saga members")}
        />
      }
    />
  );
}
