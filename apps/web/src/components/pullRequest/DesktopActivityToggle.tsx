import { useGT } from "gt-react";
import { useEffect, useState } from "react";
import { toastManager } from "../ui/toast";
import { Button } from "../ui/button";

export const DESKTOP_ACTIVITY_ENABLED_EVENT = "lecturn:activity-enabled";
export function DesktopActivityToggle() {
  const gt = useGT();
  const [enabled, setEnabled] = useState(false);
  const [pending, setPending] = useState(false);
  const activity = typeof window === "undefined" ? undefined : window.desktopBridge?.activity;
  // oxlint-disable-next-line lecturn/no-unreasoned-state-sync -- reads and subscribes to the desktop activity panel's enabled flag through the desktop bridge
  useEffect(() => {
    let mounted = true;
    void activity?.getEnabled().then((value) => {
      if (mounted) setEnabled(value);
    });
    const unsubscribe = activity?.onEnabledChange(setEnabled);
    return () => {
      mounted = false;
      unsubscribe?.();
    };
  }, [activity]);
  if (!activity) return null;
  return (
    <Button
      size="xs"
      variant="outline"
      disabled={pending}
      onClick={async () => {
        setPending(true);
        const attempt = async () => {
          await activity.setEnabled(!enabled);
          setEnabled(!enabled);
          window.dispatchEvent(
            new CustomEvent(DESKTOP_ACTIVITY_ENABLED_EVENT, { detail: !enabled }),
          );
        };
        return await attempt()
          .catch((cause: unknown) => {
            toastManager.add({
              type: "error",
              title: gt("Could not change activity panel"),
              description: cause instanceof Error ? cause.message : gt("Try again."),
            });
          })
          .finally(() => {
            setPending(false);
          });
      }}
    >
      {enabled ? gt("Hide activity notch") : gt("Show activity notch")}
    </Button>
  );
}
