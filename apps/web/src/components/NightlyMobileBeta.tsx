import { msg, T, useGT } from "gt-react";
import { m } from "~/i18n/messages";
import { parseSemver } from "@lecturn/shared/semver";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { SmartphoneIcon } from "lucide-react";
import { useEffect } from "react";

import { APP_VERSION, HOSTED_APP_CHANNEL } from "../branding";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { getLocalStorageItem, setLocalStorageItem } from "../hooks/useLocalStorage";
import { AppleIcon } from "./Icons";
import { SettingsRow } from "./settings/settingsLayout";
import { Button } from "./ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "./ui/popover";
import { QRCodeSvg } from "./ui/qr-code";
import { toastManager } from "./ui/toast";

// Lecturn ships a single TestFlight app on the servers' orchestrator, so there is no separate
// beta app for Nightly users and the notice stays off. Turn this on, with the beta link,
// once a distinct mobile beta channel exists.
export const NIGHTLY_MOBILE_BETA_AVAILABLE = false;

/** True on Nightly desktop, `npx lecturn@nightly`, and the hosted Nightly app. */
export const IS_NIGHTLY_BUILD =
  parseSemver(APP_VERSION)?.prerelease[0] === "nightly" || HOSTED_APP_CHANNEL === "nightly";

const IOS_TESTFLIGHT_URL = "https://testflight.apple.com/join/AY9PU516";

const ROW_ID = "nightly-mobile-beta";
const NOTICE_DISMISSED_STORAGE_KEY = "lecturn:nightly-mobile-beta-notice-dismissed:v1";

// Guards against a second toast from a remount or a Strict Mode effect replay.
let noticeShown = false;

function isNoticeDismissed(): boolean {
  try {
    return getLocalStorageItem(NOTICE_DISMISSED_STORAGE_KEY, Schema.Boolean) === true;
  } catch {
    return false;
  }
}

function dismissNotice() {
  try {
    setLocalStorageItem(NOTICE_DISMISSED_STORAGE_KEY, true, Schema.Boolean);
  } catch {
    // Storage is unavailable. The notice shows again on the next launch.
  }
}

/**
 * One-time Nightly toast that points to the beta mobile app. Any close (the
 * corner button, swipe, Dismiss, or the action) hides it for good on this client.
 */
export function NightlyMobileBetaNotice() {
  const navigate = useNavigate();

  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- shows the imperative nightly mobile beta toast once per client session
  useEffect(() => {
    if (!NIGHTLY_MOBILE_BETA_AVAILABLE || !IS_NIGHTLY_BUILD || noticeShown || isNoticeDismissed())
      return;
    noticeShown = true;
    const toastId = toastManager.add({
      title: m(msg("Nightly needs the beta mobile app")),
      description: m(
        msg("Nightly uses a newer orchestrator than the public Lecturn mobile app can connect to."),
      ),
      timeout: 0,
      onClose: dismissNotice,
      actionProps: {
        children: m(msg("Get the beta app")),
        onClick: () => {
          toastManager.close(toastId);
          void navigate({ to: "/settings/general", hash: ROW_ID });
        },
      },
      data: {
        leadingIcon: <SmartphoneIcon className="size-4" />,
        actionLayout: "stacked-end",
        secondaryActionProps: {
          children: m(msg("Dismiss")),
          onClick: () => toastManager.close(toastId),
        },
        secondaryActionVariant: "ghost",
      },
    });
  }, [navigate]);

  return null;
}

/** QR code plus a copy button for one beta link. */
function BetaLinkQr({ url, label }: { url: string; label: string }) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <div className="flex flex-col items-center gap-2">
      <div className="rounded-lg bg-white p-1.5">
        <QRCodeSvg value={url} size={128} level="M" marginSize={1} title={label} />
      </div>
      <Button size="xs" variant="outline" onClick={() => copyToClipboard(url)}>
        {isCopied ? gt("Copied") : gt("Copy link")}
      </Button>
    </div>
  );
}

/** Settings → General → About row with the beta app links. Render it only for Nightly. */
export function NightlyMobileBetaRow() {
  const gt = useGT();
  return (
    <SettingsRow
      id={ROW_ID}
      title={gt("Mobile app")}
      description={gt("Nightly needs the beta app. The public mobile app cannot connect.")}
      control={
        <div className="flex items-center gap-2">
          <Popover>
            <PopoverTrigger render={<Button size="sm" variant="outline" />}>
              <AppleIcon />
              iPhone
            </PopoverTrigger>
            <PopoverPopup align="end">
              <div className="flex flex-col gap-3">
                <div className="space-y-1">
                  <PopoverTitle>
                    <T>TestFlight beta</T>
                  </PopoverTitle>
                  <p className="text-xs text-muted-foreground">
                    <T>Scan with your iPhone camera.</T>
                  </p>
                </div>
                <BetaLinkQr url={IOS_TESTFLIGHT_URL} label={gt("TestFlight beta link")} />
              </div>
            </PopoverPopup>
          </Popover>
        </div>
      }
    />
  );
}
