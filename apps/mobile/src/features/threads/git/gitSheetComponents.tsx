import { sourceControlClients } from "@lecturn/client-runtime/source-control-clients";
import { changeRequestTermKind } from "../../../lib/changeRequestTerm";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { msg } from "gt-react-native";
import type { ComponentProps } from "react";
import { Platform, Pressable, View } from "react-native";
import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import type { MessageResolver } from "../../../i18n/messages";
import { cn } from "../../../lib/cn";

export function SheetActionButton(props: {
  readonly icon: ComponentProps<typeof SymbolView>["name"];
  readonly label: string;
  readonly disabled?: boolean;
  readonly tone?: "primary" | "secondary" | "danger";
  readonly onPress: () => void;
}) {
  if (Platform.OS === "android")
    return (
      <View className="flex-1">
        <Button
          label={props.label}
          icon={props.icon}
          tone={props.tone}
          disabled={props.disabled}
          onPress={props.onPress}
          fullWidth
        />
      </View>
    );
  const tone = props.tone ?? "secondary";
  const textColorClassName =
    tone === "primary"
      ? "accent-primary-foreground"
      : tone === "danger"
        ? "accent-danger-foreground"
        : "accent-secondary-foreground";

  return (
    <Pressable
      accessibilityRole="button"
      className={cn(
        "min-h-[48px] flex-1 items-center justify-center rounded-full px-4 py-3 active:opacity-70 disabled:opacity-[0.45]",
        tone === "primary"
          ? "bg-primary"
          : tone === "danger"
            ? "border border-danger-border bg-danger"
            : "border border-border bg-glass-surface",
      )}
      disabled={props.disabled}
      onPress={props.onPress}
    >
      <View className="max-w-full flex-row items-center justify-center gap-2">
        <SymbolView
          name={props.icon}
          size={16}
          tintColorClassName={textColorClassName}
          type="monochrome"
        />
        <Text
          className={cn(
            "shrink text-center text-sm font-lecturn-medium",
            tone === "primary"
              ? "text-primary-foreground"
              : tone === "danger"
                ? "text-danger-foreground"
                : "text-secondary-foreground",
          )}
        >
          {props.label}
        </Text>
      </View>
    </Pressable>
  );
}

export function menuItemIconName(
  icon: "commit" | "push" | "pr",
): ComponentProps<typeof SymbolView>["name"] {
  if (icon === "commit") return "checkmark.circle";
  if (icon === "push") return "arrow.up.circle";
  return "arrow.up.right.circle";
}

export function statusSummary(
  gitStatus: {
    readonly isRepo?: boolean;
    readonly hasWorkingTreeChanges?: boolean;
    readonly workingTree?: { readonly files: readonly { readonly path: string }[] };
    readonly aheadCount?: number;
    readonly behindCount?: number;
    readonly pr?: { readonly state?: string; readonly number?: number } | null;
    readonly sourceControlProvider?: { readonly kind: string } | null;
  } | null,
  resolve: MessageResolver,
): string {
  if (!gitStatus) {
    return resolve(msg("Loading branch status\u2026"));
  }

  if (!gitStatus.isRepo) {
    return resolve(msg("Not a git repository"));
  }

  const parts: string[] = [];
  if (gitStatus.hasWorkingTreeChanges) {
    const fileCount = gitStatus.workingTree?.files.length ?? 0;
    parts.push(
      resolve(
        msg("{count, plural, one {{count} file changed} other {{count} files changed}}", {
          count: fileCount,
        }),
      ),
    );
  } else {
    parts.push(resolve(msg("Clean", { $context: "git working tree has no changes" })));
  }
  if ((gitStatus.aheadCount ?? 0) > 0) {
    parts.push(
      resolve(
        msg("{count, plural, one {{count} ahead} other {{count} ahead}}", {
          count: gitStatus.aheadCount,
        }),
      ),
    );
  }
  if ((gitStatus.behindCount ?? 0) > 0) {
    parts.push(
      resolve(
        msg("{count, plural, one {{count} behind} other {{count} behind}}", {
          count: gitStatus.behindCount,
        }),
      ),
    );
  }
  if (gitStatus.pr?.state === "open") {
    const term = changeRequestTermKind(
      sourceControlClients.get(gitStatus.sourceControlProvider?.kind).changeRequest,
    );
    parts.push(
      resolve(
        msg(
          "{term, select, mr {MR #{number} open} cr {change request #{number} open} other {PR #{number} open}}",
          { term, number: gitStatus.pr.number },
        ),
      ),
    );
  }

  return parts.join(" \u00b7 ");
}
