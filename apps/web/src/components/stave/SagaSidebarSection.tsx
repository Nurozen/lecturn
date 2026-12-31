import { StaveLifecycleBadge } from "./StaveLifecycleBadge";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";
import { ChevronDownIcon, ChevronRightIcon, MoreHorizontalIcon } from "lucide-react";
import { AuthOrchestrationOperateScope, type StaveOperation } from "@lecturn/contracts";
import type {
  SidebarProjectSnapshot,
  SidebarProjectGroupMember,
} from "../../sidebarProjectGrouping";
import { readLocalApi } from "../../localApi";
import { readEnvironmentScope } from "../../state/session";
import { openStaveWizard } from "../../staveWizard";
import { Button } from "../ui/button";
import { Badge } from "../ui/badge";
import { StaveConfirmDialog } from "./StaveConfirmDialog";
import { useSagaSidebarTree } from "./useSagaSidebarTree";
import { staveSagaBadgeLabel, staveSagaMemberBadges } from "./staveSaga.logic";
import { readSquireContainerTrackMenu } from "../squire/track/readSquireTrack";
import { buildSquireTrackMenuItems } from "../squire/track/squireTrack.logic";
import { useSquireTrack } from "../squire/track/useSquireTrack";

export function SagaSidebarSection({
  projects,
  onOpen,
}: {
  projects: readonly SidebarProjectSnapshot[];
  onOpen: (project: SidebarProjectSnapshot) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { tree, enabledKeys, availableKeys, nest } = useSagaSidebarTree(projects);
  const squireTrack = useSquireTrack();
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [confirmation, setConfirmation] = useState<{
    member: SidebarProjectGroupMember;
    operation: StaveOperation;
  } | null>(null);
  const sagas = tree.filter((node) =>
    node.group.members.some(({ project }) => enabledKeys.has(project.physicalProjectKey)),
  );
  if (!nest || sagas.length === 0) return null;
  const menu = async (member: SidebarProjectGroupMember, position: { x: number; y: number }) => {
    const api = readLocalApi();
    if (!api || !member.stave) return;
    const enabled =
      availableKeys.has(member.physicalProjectKey) &&
      readEnvironmentScope(member.environmentId, AuthOrchestrationOperateScope) &&
      !!member.stave.createdAt &&
      member.stave.state !== "archived";
    const squireMenu = readSquireContainerTrackMenu(member.environmentId, {
      kind: "staveSaga",
      targetId: member.stave.spaceId,
    });
    const action = await api.contextMenu.show(
      [
        { id: "add-member", label: gt("Add member"), disabled: !enabled },
        { id: "archive-saga", label: gt("Archive saga"), disabled: !enabled },
        ...(squireMenu
          ? buildSquireTrackMenuItems(squireMenu.state, m, { separatorBefore: true })
          : []),
      ],
      position,
    );
    if (action && squireTrack.handleContainerMenu(squireMenu, action)) return;
    if (action === "add-member")
      openStaveWizard({
        environmentId: member.environmentId,
        kind: "space",
        saga: { root: member.workspaceRoot },
      });
    if (action === "archive-saga")
      setConfirmation({
        member,
        operation: {
          kind: "sagaArchive",
          sagaRoot: member.workspaceRoot,
          ...(member.stave.createdAt ? { expectedManifestCreatedAt: member.stave.createdAt } : {}),
          force: false,
          memory: "keep",
        },
      });
  };
  return (
    <section className="border-t border-border/60 px-2 py-2" aria-label={gt("Sagas")}>
      <p className="px-2 pb-1 text-xs font-medium text-muted-foreground">
        <T>Sagas</T>
      </p>
      {sagas.map((node) => {
        const project = projects.find((candidate) => candidate.projectKey === node.group.key)!;
        const members = project.memberProjects.filter((member) =>
          enabledKeys.has(member.physicalProjectKey),
        );
        const closed = collapsed.has(project.projectKey);
        return (
          <div key={project.projectKey}>
            <div className="flex items-center gap-1">
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={
                  closed
                    ? gt("Expand {name}", { name: project.displayName })
                    : gt("Collapse {name}", { name: project.displayName })
                }
                aria-expanded={!closed}
                onClick={() =>
                  setCollapsed((previous) => {
                    const next = new Set(previous);
                    if (closed) next.delete(project.projectKey);
                    else next.add(project.projectKey);
                    return next;
                  })
                }
              >
                {closed ? <ChevronRightIcon /> : <ChevronDownIcon />}
              </Button>
              <button
                data-lecturn-hover
                className="min-w-0 flex-1 truncate text-left text-xs"
                onClick={() => onOpen(project)}
                onContextMenu={(event) => {
                  if (members.length === 1) {
                    event.preventDefault();
                    void menu(members[0]!, { x: event.clientX, y: event.clientY });
                  }
                }}
              >
                {project.displayName}
              </button>
              <StaveLifecycleBadge
                notices={project.memberProjects.map((member) => member.notice)}
              />
              {members.map((member) => (
                <Button
                  key={member.physicalProjectKey}
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt("Saga actions for {name}", {
                    name: member.environmentLabel ?? member.workspaceRoot,
                  })}
                  onClick={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect();
                    void menu(member, { x: rect.left, y: rect.bottom });
                  }}
                >
                  <MoreHorizontalIcon />
                </Button>
              ))}
            </div>
            {!closed ? (
              <div className="ml-5 border-l border-border/60 pl-2">
                {node.children.map((child) => {
                  const target = projects.find(
                    (candidate) => candidate.projectKey === child.group.key,
                  )!;
                  return (
                    <button
                      data-lecturn-hover
                      key={child.group.key}
                      className="flex w-full flex-wrap items-center gap-1 rounded px-1 py-1.5 text-left text-xs hover:bg-accent"
                      onClick={() => onOpen(target)}
                    >
                      <span className="mr-auto truncate">{target.displayName}</span>
                      <StaveLifecycleBadge
                        notices={target.memberProjects.map((member) => member.notice)}
                      />
                      {child.memberStatus
                        ? staveSagaMemberBadges(child.memberStatus).map((badge) => (
                            <Badge key={badge} variant={badge === "dirty" ? "warning" : "outline"}>
                              {staveSagaBadgeLabel(badge, m)}
                            </Badge>
                          ))
                        : null}
                    </button>
                  );
                })}
                {node.children.length === 0 ? (
                  <p className="py-1 text-xs text-muted-foreground">
                    <T>No open member projects.</T>
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
      {confirmation ? (
        <StaveConfirmDialog
          environmentId={confirmation.member.environmentId}
          title={gt("Archive saga")}
          operation={confirmation.operation}
          onClose={() => setConfirmation(null)}
          onFinished={() => {}}
        />
      ) : null}
    </section>
  );
}
