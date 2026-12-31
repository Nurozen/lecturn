import { HStack, Image, Link, Rectangle, Spacer, Text, VStack, ZStack } from "@expo/ui/swift-ui";
import type { ComponentProps, ReactNode } from "react";
import type { RelayPullRequestActivity } from "@lecturn/contracts";
import {
  accessibilityElement,
  accessibilityLabel,
  activityBackgroundTint,
  background,
  clipShape,
  font,
  foregroundStyle,
  frame,
  layoutPriority,
  lineLimit,
  minimumScaleFactor,
  padding,
  opacity,
  resizable,
  strokeBorder,
  widgetURL,
} from "@expo/ui/swift-ui/modifiers";
import {
  createLiveActivity,
  type LiveActivityComponent,
  type LiveActivityLayout,
} from "expo-widgets";

type LiveActivityEnvironment = Parameters<LiveActivityComponent<AgentActivityProps>>[1];

export type AgentActivityPhase =
  | "starting"
  | "running"
  | "waiting_for_approval"
  | "waiting_for_input"
  | "completed"
  | "failed"
  | "stale";

export interface AgentActivityRowProps {
  readonly environmentId: string;
  readonly threadId: string;
  readonly projectTitle: string;
  readonly threadTitle: string;
  readonly modelTitle: string;
  readonly phase: AgentActivityPhase;
  readonly status: string;
  readonly updatedAt: string;
  readonly deepLink: string;
  readonly pullRequest?: RelayPullRequestActivity;
}

/**
 * Copy for the widget extension, which runs without the app's catalogs. Count-keyed tables hold
 * one string per count. Live Activities updated by push have none and fall back to English.
 */
export interface AgentActivityText {
  readonly outOfDate: string;
  readonly failed: string;
  readonly done: string;
  readonly workFailed: string;
  readonly workCompleted: string;
  readonly activityNeedsAttention: string;
  readonly activityCompleted: string;
  readonly statusOutOfDate: string;
  readonly approval: string;
  readonly input: string;
  readonly noActiveAgents: string;
  readonly activeAgents: Readonly<Record<string, string>>;
  readonly activeActivities: Readonly<Record<string, string>>;
  readonly active: Readonly<Record<string, string>>;
  readonly needAttention: Readonly<Record<string, string>>;
  readonly needYou: Readonly<Record<string, string>>;
}

export interface AgentActivityProps {
  readonly accountId?: string;
  readonly accountLabel?: string;
  readonly accountColor?: string;
  readonly iosMajorVersion?: number;
  readonly text?: AgentActivityText;
  readonly title: string;
  readonly subtitle: string;
  readonly activeCount: number;
  readonly updatedAt: string;
  readonly activities: ReadonlyArray<AgentActivityRowProps>;
}

// Widget serialization excludes module helpers; use only imported view/modifier factories.
export function AgentActivity(
  props: AgentActivityProps,
  environment: LiveActivityEnvironment,
): LiveActivityLayout {
  "widget";

  const text = props.text;
  // Keep these literals inside the serialized widget function. Match Lecturn's
  // dark app chrome even when macOS mirrors the activity in a light appearance.
  // Prefer the host's own answer; older hosts only report the OS version.
  const glass = environment.isLiquidGlassAvailable ?? (props.iosMajorVersion ?? 18) >= 26;
  const navy = "#061522";
  // On glass, hierarchical styles inherit the system's foreground treatment,
  // including tinted and vibrant presentations, rather than resolving to a label color.
  type Foreground = Parameters<typeof foregroundStyle>[0];
  const primaryForeground: Foreground = glass
    ? { type: "hierarchical", style: "primary" }
    : "#dfc7a4";
  const secondaryForeground: Foreground = glass
    ? { type: "hierarchical", style: "secondary" }
    : "#a5957f";
  const monochrome =
    environment.widgetRenderingMode === "accented" || environment.widgetRenderingMode === "vibrant";
  const gold = "#e6bc63";
  const accountColor = /^#[0-9a-f]{6}$/i.test(props.accountColor ?? "")
    ? props.accountColor
    : undefined;
  // Tint the system-owned glass, leaving the brand and status colors stable.
  const glassBackground = accountColor ? `${accountColor}40` : "#00000000";
  const darkBackground = accountColor
    ? `#${[1, 3, 5]
        .map((offset) =>
          Math.round(
            parseInt(navy.slice(offset, offset + 2), 16) * 0.75 +
              parseInt(accountColor.slice(offset, offset + 2), 16) * 0.25,
          )
            .toString(16)
            .padStart(2, "0"),
        )
        .join("")}`
    : navy;
  const subdued = environment.isLuminanceReduced === true;
  // The compact/minimal host chrome remains system-owned (including on Mac).
  const systemGold = environment.colorScheme === "light" ? "#996918" : gold;

  const phaseTint = (phase: AgentActivityPhase | undefined, systemSurface = false): Foreground => {
    if (subdued) return systemSurface ? "secondary" : secondaryForeground;
    if (monochrome) return primaryForeground;
    const isLightScheme = systemSurface && environment.colorScheme === "light";
    switch (phase) {
      case "waiting_for_approval":
      case "waiting_for_input":
        return isLightScheme ? "#9a6700" : "#f0b34d";
      case "failed":
        return isLightScheme ? "#b42318" : "#f07868";
      case "completed":
        return isLightScheme ? "#087f5b" : "#56c5a1";
      case "stale":
        return isLightScheme ? "#626a73" : "#a6adb6";
      case "starting":
      case "running":
      default:
        return isLightScheme ? "#996918" : gold;
    }
  };

  const phasePriority = (phase: AgentActivityPhase): number => {
    if (phase === "waiting_for_approval" || phase === "waiting_for_input") return 0;
    if (phase === "failed") return 1;
    if (phase === "running" || phase === "starting") return 2;
    return 3;
  };
  // Mark in-flight rows stale after expiry so they cannot claim agents still work.
  const activities: ReadonlyArray<AgentActivityRowProps> = environment.isStale
    ? props.activities.map((row) =>
        row.phase === "completed" || row.phase === "failed"
          ? row
          : { ...row, phase: "stale", status: text?.outOfDate ?? "Out of date" },
      )
    : props.activities;
  const ordered = [...activities].sort((a, b) => phasePriority(a.phase) - phasePriority(b.phase));
  const hasPullRequests = ordered.some((row) => row.pullRequest !== undefined);
  const row0 = ordered[0];
  const row1 = ordered[1];
  const row2 = ordered[2];
  const row3 = ordered[3];
  const row4 = ordered[4];

  const attentionRows = activities.filter(
    (row) => row.phase === "waiting_for_approval" || row.phase === "waiting_for_input",
  );
  const attentionRow = attentionRows[0];
  const failedRow = activities.find((row) => row.phase === "failed");
  const heroRow = attentionRow ?? failedRow ?? row0;
  const tint = phaseTint(heroRow?.phase);
  const headerTint = attentionRow
    ? phaseTint(attentionRow.phase)
    : failedRow
      ? phaseTint(failedRow.phase)
      : tint;

  const allDone = props.activeCount === 0;
  const doneLabel = failedRow ? (text?.failed ?? "Failed") : (text?.done ?? "Done");
  const outcomeLabel = hasPullRequests
    ? failedRow
      ? (text?.activityNeedsAttention ?? "Activity needs attention")
      : (text?.activityCompleted ?? "Activity completed")
    : failedRow
      ? (text?.workFailed ?? "Agent work failed")
      : (text?.workCompleted ?? "Agent work completed");

  const agentWord = props.activeCount === 1 ? "agent" : "agents";
  const agentsLabel = allDone
    ? outcomeLabel
    : environment.isStale
      ? (text?.statusOutOfDate ?? "Agent status out of date")
      : hasPullRequests
        ? (text?.activeActivities[String(props.activeCount)] ??
          `${props.activeCount} active ${props.activeCount === 1 ? "activity" : "activities"}`)
        : (text?.activeAgents[String(props.activeCount)] ??
          `${props.activeCount} active ${agentWord}`);
  const attentionSuffix =
    attentionRows.length > 0
      ? (text?.needAttention[String(attentionRows.length)] ??
        `${attentionRows.length} need${attentionRows.length === 1 ? "s" : ""} attention`)
      : "";
  const activeLabel = allDone
    ? doneLabel
    : environment.isStale
      ? (text?.outOfDate ?? "Out of date")
      : (text?.active[String(props.activeCount)] ?? `${props.activeCount} active`);
  const showCompactGlyph = !attentionRow && !failedRow && !allDone && !environment.isStale;
  const summary = attentionSuffix || activeLabel;

  // Widget taps target the containing app, so its production scheme is safe in every build.
  const deepLinkRow = attentionRow ?? row0;
  const deepLink =
    deepLinkRow && deepLinkRow.deepLink.startsWith("/") && !deepLinkRow.deepLink.startsWith("//")
      ? `lecturn://${deepLinkRow.deepLink.slice(1)}${props.accountId ? `?accountId=${encodeURIComponent(props.accountId)}` : ""}`
      : null;
  const linkModifiers = deepLink ? [widgetURL(deepLink)] : [];

  type SFName = NonNullable<ComponentProps<typeof Image>["systemName"]>;
  const phaseSymbol = (phase: AgentActivityPhase): SFName => {
    switch (phase) {
      case "waiting_for_approval":
        return "exclamationmark.circle.fill";
      case "waiting_for_input":
        return "questionmark.circle.fill";
      case "failed":
        return "xmark.octagon.fill";
      case "completed":
        return "checkmark.circle.fill";
      case "starting":
        return "circle.dotted";
      case "stale":
        return "clock.arrow.circlepath";
      case "running":
      default:
        // Matches the thread list's Working indicator.
        return "circle.dashed";
    }
  };

  // SF Symbols, like the logo, ignore frame/foregroundStyle applied directly to
  // the image; size + tint them through a container the resizable symbol fills.
  const renderGlyph = (
    systemName: SFName,
    size: number,
    color: Foreground,
    modifiers: typeof linkModifiers = [],
  ) => (
    <HStack
      modifiers={[frame({ width: size, height: size }), foregroundStyle(color), ...modifiers]}
    >
      <Image systemName={systemName} modifiers={[resizable()]} />
    </HStack>
  );

  const renderAgentRow = (row: AgentActivityRowProps) => (
    <HStack
      spacing={7}
      alignment="center"
      modifiers={
        row.phase === "running"
          ? [
              padding({ horizontal: 4, vertical: 2 }),
              strokeBorder({
                color: subdued ? "#655032" : gold,
                style: { lineWidth: 0.7 },
                cornerRadius: 5,
                shape: "roundedRectangle",
              }),
            ]
          : []
      }
    >
      <Text
        modifiers={[
          font({ weight: "semibold", size: 13 }),
          foregroundStyle(primaryForeground),
          lineLimit(1),
        ]}
      >
        {row.threadTitle}
      </Text>
      {/* Bare texts share shrinkage proportionally; project frames or layoutPriority would prevent balanced truncation. */}
      {row.projectTitle !== row.threadTitle ? (
        <Text modifiers={[font({ size: 11 }), foregroundStyle(secondaryForeground), lineLimit(1)]}>
          {row.projectTitle}
        </Text>
      ) : null}
      <Spacer minLength={8} />
      {row.phase !== "running" ? (
        <Text
          modifiers={[
            font({ weight: "semibold", size: 11 }),
            foregroundStyle(phaseTint(row.phase)),
            layoutPriority(1),
          ]}
        >
          {row.status}
        </Text>
      ) : null}
    </HStack>
  );

  // PR rows use two bounded lines and a smaller row budget. The widget is a
  // glanceable snapshot; taps open authenticated controls, never a mutation URL.
  const renderCompactRow = (row: AgentActivityRowProps) => {
    const pr = row.pullRequest;
    if (!pr) return renderAgentRow(row);
    const content = (
      <VStack alignment="leading" spacing={2}>
        <Text
          modifiers={[
            font({ weight: "semibold", size: 12 }),
            foregroundStyle(primaryForeground),
            lineLimit(1),
          ]}
        >
          {`#${pr.number} ${pr.repository.slice(0, 64)} · CI ${pr.checks} · Required ${pr.requiredChecks}`}
        </Text>
        <Text
          modifiers={[
            font({ size: 10 }),
            foregroundStyle(pr.stale ? secondaryForeground : phaseTint(row.phase)),
            lineLimit(1),
          ]}
        >
          {/* oxlint-disable-next-line lecturn/no-untranslated-copy -- watch states as the relay pushes them; the widget has no catalogs */}
          {`${pr.stale ? "Stale · " : ""}${pr.watching ? "Watching" : "Paused"} · ${pr.manager} · Merge ${pr.authorization}`}
        </Text>
      </VStack>
    );
    const destination =
      row.deepLink.startsWith("/pr-watches/") && !/[?#]/.test(row.deepLink)
        ? `lecturn://${row.deepLink.slice(1)}${props.accountId ? `?accountId=${encodeURIComponent(props.accountId)}` : ""}`
        : null;
    return destination ? <Link destination={destination}>{content}</Link> : content;
  };

  // Image views only honor `resizable` directly (frame/foregroundStyle are
  // dropped), so we size it via a container frame the resizable image fills and
  // tint it through the container's foreground style, which the template image
  // inherits.
  const renderLogo = (height: number, color: Foreground, modifiers: typeof linkModifiers = []) => (
    <HStack modifiers={[frame({ width: height, height }), foregroundStyle(color), ...modifiers]}>
      <Image assetName="LecturnMark" modifiers={[resizable()]} />
    </HStack>
  );

  // WidgetKit snapshots do not support an ongoing animation loop. A broad
  // highlight gives the thread its sheen without timers or extra activity pushes.
  const renderThread = () => (
    <Rectangle
      modifiers={[
        frame({ height: 1 }),
        foregroundStyle({
          type: "linearGradient",
          colors: subdued
            ? ["#263746", "#6c583a", "#263746"]
            : ["#263746", "#9c7133", "#f4deb0", "#d9a34e", "#263746"],
          startPoint: { x: 0, y: 0 },
          endPoint: { x: 1, y: 0 },
        }),
      ]}
    />
  );
  // The image has lower layout priority so the content decides the widget's
  // height. It is a bundled original-color asset, never a remote image fetch.
  const brandedSurface = (content: ReactNode, radius = 20, expanded = false) => (
    <ZStack
      modifiers={[
        ...(glass
          ? expanded && accountColor
            ? [background(glassBackground)]
            : []
          : [background(darkBackground)]),
        clipShape("roundedRectangle", radius),
      ]}
    >
      <HStack modifiers={[layoutPriority(-1), opacity(subdued ? 0.16 : 0.6)]}>
        <Image assetName="LecturnNightSky" modifiers={[resizable()]} />
      </HStack>
      {content}
    </ZStack>
  );
  const surface = [
    clipShape("roundedRectangle", 20),
    strokeBorder({
      color: subdued ? "#263746" : "#655032",
      style: { lineWidth: 0.5 },
      cornerRadius: 20,
      shape: "roundedRectangle",
    }),
    // iOS owns the Live Activity glass surface. Applying glassEffect to its
    // content makes the native iOS 26 widget render an empty card, even though
    // the serialized layout contains all of its text and rows.
    activityBackgroundTint(glass ? glassBackground : darkBackground),
  ];

  return {
    banner: brandedSurface(
      <VStack
        alignment="leading"
        spacing={5}
        modifiers={[
          padding({ horizontal: 14, vertical: 12 }),
          ...surface,
          ...(deepLink ? [widgetURL(deepLink)] : []),
        ]}
      >
        <HStack spacing={10} alignment="center">
          {renderLogo(24, subdued ? secondaryForeground : gold)}
          <VStack alignment="leading" spacing={2}>
            <Text
              modifiers={[
                font({ weight: "semibold", size: 13 }),
                foregroundStyle(subdued ? secondaryForeground : gold),
                lineLimit(1),
              ]}
            >
              {props.accountLabel ? `${props.accountLabel} · ${agentsLabel}` : agentsLabel}
            </Text>
            {attentionSuffix ? (
              <Text
                modifiers={[
                  font({ weight: "semibold", size: 11 }),
                  foregroundStyle(headerTint),
                  lineLimit(1),
                ]}
              >
                {attentionSuffix}
              </Text>
            ) : null}
          </VStack>
          <Spacer minLength={0} />
        </HStack>
        {renderThread()}
        {row0 ? renderCompactRow(row0) : null}
        {row1 ? renderCompactRow(row1) : null}
        {row2 ? renderCompactRow(row2) : null}
        {!hasPullRequests && row3 ? renderCompactRow(row3) : null}
        {!hasPullRequests && row4 ? renderCompactRow(row4) : null}
      </VStack>,
    ),
    bannerSmall: brandedSurface(
      <VStack
        alignment="leading"
        spacing={5}
        modifiers={[padding({ all: 10 }), ...surface, ...(deepLink ? [widgetURL(deepLink)] : [])]}
      >
        <HStack spacing={7} alignment="center">
          {renderLogo(18, subdued ? secondaryForeground : gold)}
          <Text
            modifiers={[
              font({ weight: "bold", size: 13 }),
              foregroundStyle(headerTint),
              lineLimit(1),
            ]}
          >
            {attentionRows.length > 0 ? summary : activeLabel}
          </Text>
          <Spacer minLength={6} />
        </HStack>
        {renderThread()}
        {row0 ? (
          <HStack spacing={7} alignment="center">
            <Text
              modifiers={[
                font({ weight: "semibold", size: 12 }),
                foregroundStyle(primaryForeground),
                lineLimit(1),
              ]}
            >
              {row0.pullRequest
                ? `#${row0.pullRequest.number} ${row0.pullRequest.repository.slice(0, 32)}`
                : row0.threadTitle}
            </Text>
            <Spacer minLength={6} />
            <Text modifiers={[font({ size: 11 }), foregroundStyle(phaseTint(row0.phase))]}>
              {row0.pullRequest ? `CI ${row0.pullRequest.checks}` : row0.status}
            </Text>
          </HStack>
        ) : null}
      </VStack>,
    ),
    compactLeading: renderLogo(16, subdued ? "secondary" : systemGold, linkModifiers),
    // While agents are only working, stay quiet: the thread list's Working
    // glyph marks the activity without a count. Labels appear only for
    // attention or outcomes.
    compactTrailing: showCompactGlyph ? (
      <HStack
        modifiers={[
          padding({ trailing: 2 }),
          accessibilityElement("ignore"),
          accessibilityLabel(agentsLabel),
          ...linkModifiers,
        ]}
      >
        {renderGlyph(phaseSymbol(heroRow?.phase ?? "running"), 14, phaseTint(heroRow?.phase, true))}
      </HStack>
    ) : (
      <Text
        modifiers={[
          font({ weight: "semibold", size: 11 }),
          foregroundStyle(phaseTint(heroRow?.phase, true)),
          lineLimit(1),
          minimumScaleFactor(0.5),
          ...linkModifiers,
        ]}
      >
        {attentionRow
          ? attentionRow.phase === "waiting_for_approval"
            ? // oxlint-disable-next-line lecturn/no-untranslated-copy -- fallback for a Live Activity without translated text
              (text?.approval ?? "Approval")
            : // oxlint-disable-next-line lecturn/no-untranslated-copy -- fallback for a Live Activity without translated text
              (text?.input ?? "Input")
          : failedRow
            ? // oxlint-disable-next-line lecturn/no-untranslated-copy -- fallback for a Live Activity without translated text
              (text?.failed ?? "Failed")
            : activeLabel}
      </Text>
    ),
    minimal: heroRow
      ? renderGlyph(phaseSymbol(heroRow.phase), 15, phaseTint(heroRow.phase, true), linkModifiers)
      : renderLogo(14, subdued ? "secondary" : systemGold, linkModifiers),
    expandedLeading: (
      <HStack
        spacing={5}
        alignment="center"
        modifiers={[
          padding({ horizontal: 8, vertical: 4 }),
          background(glass && accountColor ? glassBackground : darkBackground),
          clipShape("roundedRectangle", 10),
        ]}
      >
        {renderLogo(18, subdued ? secondaryForeground : gold)}
        <Text modifiers={[font({ weight: "bold", size: 13 }), foregroundStyle(tint)]}>
          {allDone || environment.isStale ? activeLabel : `${props.activeCount}`}
        </Text>
      </HStack>
    ),
    expandedCenter: null,
    expandedTrailing: null,
    expandedBottom: brandedSurface(
      <VStack
        alignment="leading"
        spacing={5}
        modifiers={
          deepLink
            ? [
                padding({ vertical: 4, horizontal: 8 }),
                clipShape("roundedRectangle", 10),
                widgetURL(deepLink),
              ]
            : [padding({ vertical: 4, horizontal: 8 }), clipShape("roundedRectangle", 10)]
        }
      >
        {renderThread()}
        {row0 ? renderCompactRow(row0) : null}
        {row1 ? renderCompactRow(row1) : null}
        {!hasPullRequests && row2 ? renderCompactRow(row2) : null}
      </VStack>,
      10,
      true,
    ),
  };
}

export default createLiveActivity<AgentActivityProps>("AgentActivity", AgentActivity);
